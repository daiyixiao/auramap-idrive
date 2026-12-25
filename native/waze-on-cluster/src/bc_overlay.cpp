// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 FullView contributors
#include "bc_overlay.h"

#include <sys/stat.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"
#pragma GCC diagnostic ignored "-Wunused-value"
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_JPEG
#define STBI_ONLY_PNG
#define STBI_NO_STDIO
#define STBI_NO_FAILURE_STRINGS
#include "stb_image.h"
#pragma GCC diagnostic pop

namespace woc {
namespace {

const int kCnBaselineTop = 25;

void fill_rect_alpha(std::vector<uint8_t> *mask, uint32_t w, uint32_t h,
                     int x0, int y0, int rw, int rh, uint8_t a)
{
    const int x1 = std::min<int>((int)w, x0 + rw);
    const int y1 = std::min<int>((int)h, y0 + rh);
    const int sx = std::max<int>(0, x0);
    const int sy = std::max<int>(0, y0);
    for (int y = sy; y < y1; y++) {
        for (int x = sx; x < x1; x++) {
            uint8_t &d = (*mask)[(size_t)y * w + (size_t)x];
            if (a > d)
                d = a;
        }
    }
}

void fill_rect_chroma(std::vector<uint8_t> *u, std::vector<uint8_t> *v,
                      uint32_t w, uint32_t h, int x0, int y0, int rw, int rh,
                      uint8_t uv_u, uint8_t uv_v)
{
    const int x1 = std::min<int>((int)w, x0 + rw);
    const int y1 = std::min<int>((int)h, y0 + rh);
    const int sx = std::max<int>(0, x0);
    const int sy = std::max<int>(0, y0);
    for (int y = sy; y < y1; y++) {
        for (int x = sx; x < x1; x++) {
            const size_t idx = (size_t)y * w + (size_t)x;
            (*u)[idx] = uv_u;
            (*v)[idx] = uv_v;
        }
    }
}

void draw_circle(std::vector<uint8_t> *mask, uint32_t w, uint32_t h,
                 double cx, double cy, double r, uint8_t a)
{
    const int x0 = std::max<int>(0, (int)std::floor(cx - r - 1.0));
    const int x1 = std::min<int>((int)w - 1, (int)std::ceil(cx + r + 1.0));
    const int y0 = std::max<int>(0, (int)std::floor(cy - r - 1.0));
    const int y1 = std::min<int>((int)h - 1, (int)std::ceil(cy + r + 1.0));
    for (int y = y0; y <= y1; y++) {
        for (int x = x0; x <= x1; x++) {
            const double dx = (double)x + 0.5 - cx;
            const double dy = (double)y + 0.5 - cy;
            const double dist = std::sqrt(dx * dx + dy * dy);
            if (dist >= r + 0.6)
                continue;
            const double cov = std::min(1.0, std::max(0.0, r + 0.5 - dist));
            const uint8_t val = (uint8_t)(cov * (double)a + 0.5);
            uint8_t &d = (*mask)[(size_t)y * w + (size_t)x];
            if (val > d)
                d = val;
        }
    }
}

void draw_play_icon(std::vector<uint8_t> *mask, uint32_t w, uint32_t h,
                    int x0, int y0, int sz, bool playing)
{
    if (playing) {
        for (int y = 0; y < sz; y++) {
            const int yy = y0 + y;
            if (yy < 0 || yy >= (int)h)
                continue;
            const double t = 1.0 - std::abs((double)y - (double)(sz - 1) * 0.5) / ((double)sz * 0.5);
            const int len = std::max(1, (int)(t * (double)sz * 0.9 + 0.5));
            for (int x = 0; x < len; x++) {
                const int xx = x0 + x;
                if (xx >= 0 && xx < (int)w)
                    (*mask)[(size_t)yy * w + (size_t)xx] = 255;
            }
        }
    } else {
        const int bar_w = std::max(3, sz / 3);
        const int gap = std::max(2, sz / 4);
        fill_rect_alpha(mask, w, h, x0, y0, bar_w, sz, 255);
        fill_rect_alpha(mask, w, h, x0 + bar_w + gap, y0, bar_w, sz, 255);
    }
}

void stroke_box(std::vector<uint8_t> *mask, uint32_t w, uint32_t h,
                int x0, int y0, int rw, int rh, int t, uint8_t a)
{
    fill_rect_alpha(mask, w, h, x0, y0, rw, t, a);
    fill_rect_alpha(mask, w, h, x0, y0 + rh - t, rw, t, a);
    fill_rect_alpha(mask, w, h, x0, y0, t, rh, a);
    fill_rect_alpha(mask, w, h, x0 + rw - t, y0, t, rh, a);
}

void draw_header(std::vector<uint8_t> *fg, std::vector<uint8_t> *fg_u,
                 std::vector<uint8_t> *fg_v, uint32_t w, uint32_t h,
                 const char *title, int active_idx)
{
    const uint32_t pad_x = std::max<uint32_t>(14u, w / 18);
    const uint32_t pad_y = std::max<uint32_t>(8u, h / 22);
    const uint32_t title_cap = std::max<uint32_t>(13u, std::min<uint32_t>(16u, h / 15));
    const uint32_t tw = overlay_text_width(title, title_cap);
    const uint32_t tx = tw < w ? (w - tw) / 2 : pad_x;
    overlay_put_text(fg, w, h, title, tx, pad_y, title_cap);

    /* BMW accent underline centered under the title (cyan-blue U=176, V=98) */
    const uint32_t acc_w = std::max<uint32_t>(tw + 20u, w * 28 / 100);
    const uint32_t acc_x = acc_w < w ? (w - acc_w) / 2 : pad_x;
    const uint32_t acc_y = pad_y + title_cap + 4;
    if (acc_y + 2 < h) {
        fill_rect_alpha(fg, w, h, (int)acc_x, (int)acc_y, (int)acc_w, 2, 235);
        if (fg_u && fg_v)
            fill_rect_chroma(fg_u, fg_v, w, h, (int)acc_x, (int)acc_y, (int)acc_w, 2, 176, 98);
    }

    /* Subtle full-width separator below header */
    const uint32_t div_y = acc_y + 5;
    if (div_y < h)
        fill_rect_alpha(fg, w, h, (int)pad_x, (int)div_y, (int)(w - 2 * pad_x), 1, 64);

    /* Vertical 3-dot BMW right-dial page indicator on the right edge */
    const double r_active = 3.5;
    const double r_idle = 2.2;
    const double vx = (double)(w - std::max<uint32_t>(8u, pad_x / 2)) - r_active;
    const double vy0 = (double)pad_y + 2.0;
    const double step = 11.0;
    for (int i = 0; i < 3; i++) {
        const double cy = vy0 + (double)i * step;
        const bool act = (i == active_idx);
        draw_circle(fg, w, h, vx, cy, act ? r_active : r_idle, act ? 255 : 96);
        if (act && fg_u && fg_v)
            fill_rect_chroma(fg_u, fg_v, w, h, (int)(vx - r_active - 1),
                             (int)(cy - r_active - 1), (int)(r_active * 2 + 2),
                             (int)(r_active * 2 + 2), 176, 98);
    }
}

void draw_trip_page(std::vector<uint8_t> *fg, std::vector<uint8_t> *fg_u,
                    std::vector<uint8_t> *fg_v, uint32_t w, uint32_t h, const BcData &d)
{
    draw_header(fg, fg_u, fg_v, w, h, "TRIP", 0);
    const uint32_t pad_x = std::max<uint32_t>(16u, w / 16);
    const uint32_t top_y = std::max<uint32_t>(42u, h * 19 / 100);
    const uint32_t bot_y = h - std::max<uint32_t>(10u, h / 22);
    const uint32_t area_h = bot_y > top_y ? bot_y - top_y : h / 2;
    const uint32_t row_h = area_h / 4;
    const uint32_t lbl_cap = std::max<uint32_t>(12u, std::min<uint32_t>(14u, row_h * 34 / 100));
    const uint32_t val_cap = std::max<uint32_t>(18u, std::min<uint32_t>(26u, row_h * 58 / 100));

    char v_dist[32] = "-- km";
    if (d.trip_km_x10 >= 0)
        std::snprintf(v_dist, sizeof v_dist, "%d.%d km", d.trip_km_x10 / 10, d.trip_km_x10 % 10);

    char v_time[32] = "--:--";
    if (d.drive_min >= 0)
        std::snprintf(v_time, sizeof v_time, "%d:%02d", d.drive_min / 60, d.drive_min % 60);

    char v_cons[40] = "--";
    if (d.fuel_x10 >= 0 && d.elec_x10 >= 0) {
        std::snprintf(v_cons, sizeof v_cons, "%d.%dL / %d.%dkW",
                      d.fuel_x10 / 10, d.fuel_x10 % 10, d.elec_x10 / 10, d.elec_x10 % 10);
    } else if (d.fuel_x10 >= 0) {
        std::snprintf(v_cons, sizeof v_cons, "%d.%d L/100", d.fuel_x10 / 10, d.fuel_x10 % 10);
    } else if (d.elec_x10 >= 0) {
        std::snprintf(v_cons, sizeof v_cons, "%d.%d kWh", d.elec_x10 / 10, d.elec_x10 % 10);
    }

    char v_range[32] = "-- km";
    if (d.range_km >= 0 && d.ev_range_km >= 0)
        std::snprintf(v_range, sizeof v_range, "%d+%d km", d.range_km, d.ev_range_km);
    else if (d.range_km >= 0)
        std::snprintf(v_range, sizeof v_range, "%d km", d.range_km);
    else if (d.ev_range_km >= 0)
        std::snprintf(v_range, sizeof v_range, "%d km", d.ev_range_km);

    const char *labels[4] = {"DIST", "TIME", "AVG", "RANGE"};
    const char *vals[4] = {v_dist, v_time, v_cons, v_range};
    const uint32_t right_margin = pad_x + 10;
    for (int r = 0; r < 4; r++) {
        const uint32_t ry = top_y + (uint32_t)r * row_h;
        const uint32_t ly = ry + (row_h > lbl_cap ? (row_h - lbl_cap) / 2 : 0);
        const uint32_t vy = ry + (row_h > val_cap ? (row_h - val_cap) / 2 : 0);
        overlay_put_text(fg, w, h, labels[r], pad_x, ly, lbl_cap);
        uint32_t vcap = val_cap;
        const uint32_t max_vw = w > pad_x + right_margin + 72 ? w - pad_x - right_margin - 72 : w / 2;
        while (vcap > 13u && overlay_text_width(vals[r], vcap) > max_vw)
            vcap--;
        const uint32_t vw = overlay_text_width(vals[r], vcap);
        const uint32_t vx = w > right_margin + vw ? w - right_margin - vw : pad_x;
        overlay_put_text(fg, w, h, vals[r], vx, vy + (val_cap - vcap) / 2, vcap);
        if (r < 3 && ry + row_h < h)
            fill_rect_alpha(fg, w, h, (int)pad_x, (int)(ry + row_h - 1), (int)(w - pad_x - right_margin), 1, 36);
    }
}

void draw_tpms_page(std::vector<uint8_t> *fg, std::vector<uint8_t> *fg_u,
                    std::vector<uint8_t> *fg_v, uint32_t w, uint32_t h, const BcData &d)
{
    draw_header(fg, fg_u, fg_v, w, h, "TPMS", 1);
    const uint32_t pad_x = std::max<uint32_t>(14u, w / 22);
    const uint32_t top_y = std::max<uint32_t>(44u, h * 20 / 100);
    const uint32_t bot_y = h - std::max<uint32_t>(10u, h / 22);
    const uint32_t area_h = bot_y > top_y ? bot_y - top_y : h / 2;

    /* OEM BMW top-down car silhouette + 4 wheel markers down the middle */
    const int car_w = std::max(44, (int)(w * 14 / 100));
    const int car_h = std::max(90, (int)(area_h * 76 / 100));
    const int car_x = (int)w / 2 - car_w / 2;
    const int car_y = (int)top_y + ((int)area_h - car_h) / 2;
    stroke_box(fg, w, h, car_x, car_y, car_w, car_h, 2, 160);
    /* Front windshield + rear window accent lines */
    fill_rect_alpha(fg, w, h, car_x + 6, car_y + car_h * 24 / 100, car_w - 12, 2, 110);
    fill_rect_alpha(fg, w, h, car_x + 8, car_y + car_h * 74 / 100, car_w - 16, 2, 110);
    if (fg_u && fg_v)
        fill_rect_chroma(fg_u, fg_v, w, h, car_x, car_y, car_w, car_h, 152, 114);

    const int whl_w = 9, whl_h = std::max(18, car_h * 22 / 100);
    const int whl_lx = car_x - whl_w - 4;
    const int whl_rx = car_x + car_w + 4;
    const int whl_fy = car_y + car_h * 14 / 100;
    const int whl_ry = car_y + car_h * 64 / 100;
    const int whl_x[4] = {whl_lx, whl_rx, whl_lx, whl_rx};
    const int whl_y[4] = {whl_fy, whl_fy, whl_ry, whl_ry};

    const uint32_t p_cap = std::max<uint32_t>(20u, std::min<uint32_t>(28u, area_h * 15 / 100));
    const uint32_t sub_cap = std::max<uint32_t>(12u, std::min<uint32_t>(15u, area_h * 8 / 100));
    const uint32_t flank_max = whl_lx > (int)pad_x + 8 ? (uint32_t)(whl_lx - (int)pad_x - 8) : 60u;

    for (int i = 0; i < 4; i++) {
        const bool is_right = (i & 1) != 0;
        const bool is_rear = (i & 2) != 0;
        const bool low = d.warn[i] ||
                         (d.press_kpa[i] > 0 && d.target_kpa[i] > 0 &&
                          (d.target_kpa[i] - d.press_kpa[i] >= 30 || d.press_kpa[i] * 100 < d.target_kpa[i] * 85));

        fill_rect_alpha(fg, w, h, whl_x[i], whl_y[i], whl_w, whl_h, low ? 255 : 210);
        if (low && fg_u && fg_v)
            fill_rect_chroma(fg_u, fg_v, w, h, whl_x[i] - 2, whl_y[i] - 2, whl_w + 4, whl_h + 4, 84, 228);

        char pbuf[24] = "--";
        if (d.press_kpa[i] >= 0) {
            const int tenths = (d.press_kpa[i] + 5) / 10;
            std::snprintf(pbuf, sizeof pbuf, "%d.%d", tenths / 10, tenths % 10);
        }
        char subbuf[32] = "";
        if (d.temp_c[i] > -99 && d.target_kpa[i] > 0) {
            const int tt = (d.target_kpa[i] + 5) / 10;
            std::snprintf(subbuf, sizeof subbuf, "%dC  T%d.%d", d.temp_c[i], tt / 10, tt % 10);
        } else if (d.temp_c[i] > -99) {
            std::snprintf(subbuf, sizeof subbuf, "%d C", d.temp_c[i]);
        } else if (d.target_kpa[i] > 0) {
            const int tt = (d.target_kpa[i] + 5) / 10;
            std::snprintf(subbuf, sizeof subbuf, "T%d.%d", tt / 10, tt % 10);
        } else {
            std::snprintf(subbuf, sizeof subbuf, "bar");
        }

        const uint32_t row_y = is_rear ? (uint32_t)(top_y + area_h / 2 + 8) : (uint32_t)(top_y + 8);
        uint32_t pcap = p_cap;
        while (pcap > 14u && overlay_text_width(pbuf, pcap) > flank_max)
            pcap--;
        uint32_t scap = sub_cap;
        while (scap > 10u && overlay_text_width(subbuf, scap) > flank_max)
            scap--;
        const uint32_t pw = overlay_text_width(pbuf, pcap);
        const uint32_t sw = overlay_text_width(subbuf, scap);
        const uint32_t px = is_right ? (uint32_t)(whl_rx + whl_w + 10)
                                     : ((uint32_t)whl_lx > pw + 10 ? (uint32_t)whl_lx - pw - 10 : pad_x);
        const uint32_t sx = is_right ? (uint32_t)(whl_rx + whl_w + 10)
                                     : ((uint32_t)whl_lx > sw + 10 ? (uint32_t)whl_lx - sw - 10 : pad_x);

        overlay_put_text(fg, w, h, pbuf, px, row_y, pcap);
        overlay_put_text(fg, w, h, subbuf, sx, row_y + pcap + 5, scap);
        if (low && fg_u && fg_v) {
            const uint32_t bx = std::min(px, sx);
            const uint32_t bw = std::max(pw, sw) + 6;
            fill_rect_chroma(fg_u, fg_v, w, h, (int)bx - 3, (int)row_y - 2,
                             (int)bw, (int)(pcap + scap + 10), 84, 228);
        }
    }
}

void draw_media_page(std::vector<uint8_t> *fg, std::vector<uint8_t> *fg_u,
                     std::vector<uint8_t> *fg_v, uint32_t w, uint32_t h, const BcData &d)
{
    draw_header(fg, fg_u, fg_v, w, h, "MEDIA", 2);
    const uint32_t pad_x = std::max<uint32_t>(16u, w / 16);
    const uint32_t right_pad = pad_x + 8;
    const uint32_t top_y = std::max<uint32_t>(48u, h * 22 / 100);
    const uint32_t avail_w = w > pad_x + right_pad ? w - pad_x - right_pad : w;

    const uint32_t han_title = std::max<uint32_t>(20u, std::min<uint32_t>(26u, h * 11 / 100));
    const uint32_t cap_title = std::max<uint32_t>(16u, han_title * 4 / 5);
    const std::string title_raw = d.title.empty() ? std::string("No Media") : d.title;
    const std::string title = overlay_clip_run_scaled(title_raw, cap_title, han_title, avail_w);
    const uint32_t tw = overlay_run_width_scaled(title.c_str(), cap_title, han_title);
    const uint32_t title_x = tw < avail_w ? pad_x + (avail_w - tw) / 2 : pad_x;
    const int title_base = (int)top_y + 10 + (int)((kCnBaselineTop * han_title + 16) / 32);
    overlay_put_run_scaled(fg, w, h, title_x, title_base, cap_title, han_title, title.c_str());

    const uint32_t han_art = std::max<uint32_t>(16u, std::min<uint32_t>(20u, h * 8 / 100));
    const uint32_t cap_art = std::max<uint32_t>(14u, han_art * 4 / 5);
    if (!d.artist.empty()) {
        const std::string art = overlay_clip_run_scaled(d.artist, cap_art, han_art, avail_w);
        const uint32_t aw = overlay_run_width_scaled(art.c_str(), cap_art, han_art);
        const uint32_t art_x = aw < avail_w ? pad_x + (avail_w - aw) / 2 : pad_x;
        const int art_base = title_base + (int)han_art + 12;
        overlay_put_run_scaled(fg, w, h, art_x, art_base, cap_art, han_art, art.c_str());
    }

    /* Progress bar + play/pause glyph + mm:ss labels at bottom */
    const uint32_t bar_y = h > 44 ? h - 42 : h - 18;
    const uint32_t bar_h = 5;
    fill_rect_alpha(fg, w, h, (int)pad_x, (int)bar_y, (int)avail_w, (int)bar_h, 64);
    if (d.dur_s > 0 && d.pos_s >= 0) {
        const double frac = std::min(1.0, std::max(0.0, (double)d.pos_s / (double)d.dur_s));
        const int fill_w = std::max(2, (int)(frac * (double)avail_w + 0.5));
        fill_rect_alpha(fg, w, h, (int)pad_x, (int)bar_y, fill_w, (int)bar_h, 250);
        if (fg_u && fg_v)
            fill_rect_chroma(fg_u, fg_v, w, h, (int)pad_x, (int)bar_y, fill_w, (int)bar_h, 176, 98);
    }
    const uint32_t tcap = 13;
    const uint32_t ty = bar_y + bar_h + 7;
    if (d.pos_s >= 0 || d.dur_s > 0) {
        char pstr[16] = "--:--", dstr[16] = "--:--";
        if (d.pos_s >= 0)
            std::snprintf(pstr, sizeof pstr, "%d:%02d", d.pos_s / 60, d.pos_s % 60);
        if (d.dur_s > 0)
            std::snprintf(dstr, sizeof dstr, "%d:%02d", d.dur_s / 60, d.dur_s % 60);
        overlay_put_text(fg, w, h, pstr, pad_x, ty, tcap);
        const uint32_t dw = overlay_text_width(dstr, tcap);
        overlay_put_text(fg, w, h, dstr, pad_x + (avail_w > dw ? avail_w - dw : 0), ty, tcap);
    }
    const int icon_sz = 12;
    draw_play_icon(fg, w, h, (int)(pad_x + avail_w / 2 - (uint32_t)icon_sz / 2), (int)ty, icon_sz, d.playing);
}

/* ---- RGBA8888 OEM right-dial rendering (Cluster+ style) ----------------- */

struct RgbaCol {
    uint8_t r, g, b, a;
};

void blend_px(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, int x, int y,
              uint8_t sr, uint8_t sg, uint8_t sb, uint8_t sa)
{
    if (x < 0 || y < 0 || x >= (int)w || y >= (int)h || sa == 0)
        return;
    uint8_t *dst = &(*rgba)[((size_t)y * w + (size_t)x) * 4];
    if (sa == 255 || dst[3] == 0) {
        dst[0] = sr;
        dst[1] = sg;
        dst[2] = sb;
        dst[3] = sa;
        return;
    }
    const double s_a = (double)sa / 255.0;
    const double d_a = (double)dst[3] / 255.0;
    const double o_a = s_a + d_a * (1.0 - s_a);
    if (o_a <= 1e-6) {
        dst[0] = dst[1] = dst[2] = dst[3] = 0;
        return;
    }
    dst[0] = (uint8_t)std::min(255, (int)((sr * s_a + dst[0] * d_a * (1.0 - s_a)) / o_a + 0.5));
    dst[1] = (uint8_t)std::min(255, (int)((sg * s_a + dst[1] * d_a * (1.0 - s_a)) / o_a + 0.5));
    dst[2] = (uint8_t)std::min(255, (int)((sb * s_a + dst[2] * d_a * (1.0 - s_a)) / o_a + 0.5));
    dst[3] = (uint8_t)std::min(255, (int)(o_a * 255.0 + 0.5));
}

void rgba_fill_rect(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                    int x0, int y0, int rw, int rh, RgbaCol c)
{
    const int x1 = std::min<int>((int)w, x0 + rw);
    const int y1 = std::min<int>((int)h, y0 + rh);
    const int sx = std::max<int>(0, x0);
    const int sy = std::max<int>(0, y0);
    for (int y = sy; y < y1; y++)
        for (int x = sx; x < x1; x++)
            blend_px(rgba, w, h, x, y, c.r, c.g, c.b, c.a);
}

double round_box_sdf(double px, double py, double cx, double cy, double hw, double hh, double r)
{
    const double dx = std::abs(px - cx) - std::max(0.0, hw - r);
    const double dy = std::abs(py - cy) - std::max(0.0, hh - r);
    const double ox = std::max(dx, 0.0), oy = std::max(dy, 0.0);
    return std::sqrt(ox * ox + oy * oy) + std::min(std::max(dx, dy), 0.0) - r;
}

void rgba_fill_round_rect(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                          double x0, double y0, double rw, double rh, double r, RgbaCol c)
{
    const double rad = std::min(r, std::min(rw, rh) * 0.5);
    const double hw = rw * 0.5, hh = rh * 0.5, cx = x0 + hw, cy = y0 + hh;
    const int ix0 = std::max<int>(0, (int)std::floor(x0 - 1.0));
    const int iy0 = std::max<int>(0, (int)std::floor(y0 - 1.0));
    const int ix1 = std::min<int>((int)w - 1, (int)std::ceil(x0 + rw + 1.0));
    const int iy1 = std::min<int>((int)h - 1, (int)std::ceil(y0 + rh + 1.0));
    for (int y = iy0; y <= iy1; y++) {
        for (int x = ix0; x <= ix1; x++) {
            const double d = round_box_sdf((double)x + 0.5, (double)y + 0.5, cx, cy, hw, hh, rad);
            if (d >= 0.75)
                continue;
            const double cov = std::min(1.0, std::max(0.0, 0.75 - d));
            blend_px(rgba, w, h, x, y, c.r, c.g, c.b, (uint8_t)(cov * (double)c.a + 0.5));
        }
    }
}

void rgba_stroke_round_rect(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                            double x0, double y0, double rw, double rh, double r,
                            double stroke_w, RgbaCol c)
{
    const double rad = std::min(r, std::min(rw, rh) * 0.5);
    const double hw = rw * 0.5, hh = rh * 0.5, cx = x0 + hw, cy = y0 + hh;
    const double half_s = stroke_w * 0.5;
    const int ix0 = std::max<int>(0, (int)std::floor(x0 - stroke_w - 1.0));
    const int iy0 = std::max<int>(0, (int)std::floor(y0 - stroke_w - 1.0));
    const int ix1 = std::min<int>((int)w - 1, (int)std::ceil(x0 + rw + stroke_w + 1.0));
    const int iy1 = std::min<int>((int)h - 1, (int)std::ceil(y0 + rh + stroke_w + 1.0));
    for (int y = iy0; y <= iy1; y++) {
        for (int x = ix0; x <= ix1; x++) {
            const double d = std::abs(round_box_sdf((double)x + 0.5, (double)y + 0.5, cx, cy, hw, hh, rad)) - half_s;
            if (d >= 0.75)
                continue;
            const double cov = std::min(1.0, std::max(0.0, 0.75 - d));
            blend_px(rgba, w, h, x, y, c.r, c.g, c.b, (uint8_t)(cov * (double)c.a + 0.5));
        }
    }
}

void rgba_radial_glow(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                      double cx, double cy, double radius,
                      uint8_t r, uint8_t g, uint8_t b, uint8_t peak_alpha)
{
    if (radius <= 1.0 || peak_alpha == 0)
        return;
    const int x0 = std::max<int>(0, (int)std::floor(cx - radius));
    const int y0 = std::max<int>(0, (int)std::floor(cy - radius));
    const int x1 = std::min<int>((int)w - 1, (int)std::ceil(cx + radius));
    const int y1 = std::min<int>((int)h - 1, (int)std::ceil(cy + radius));
    for (int y = y0; y <= y1; y++) {
        for (int x = x0; x <= x1; x++) {
            const double dx = ((double)x + 0.5 - cx) / radius;
            const double dy = ((double)y + 0.5 - cy) / radius;
            const double r2 = dx * dx + dy * dy;
            if (r2 >= 1.0)
                continue;
            const double fall = (1.0 - r2);
            const uint8_t a = (uint8_t)(fall * fall * (double)peak_alpha + 0.5);
            blend_px(rgba, w, h, x, y, r, g, b, a);
        }
    }
}

enum TextAlign {
    kAlignLeft = 0,
    kAlignCenter = 1,
    kAlignRight = 2
};

/* ---------------------------------------------------------------------------
 * The right-wing widget, transcribed from Hyperionism/idrive7-cockpit-plus.
 *
 * That widget is authored on the 536x520 right wing with a 356x354 content box
 * at (42,98). Every number below is the reference's own -- its 176 px cover,
 * its 32/28/25 px readings, its 356 px slant rail at y 440 -- and `RwFrame` is
 * the only adaptation: it fits that box onto whatever card the profile asked
 * for, so the page keeps the reference's proportions at any size.
 * ------------------------------------------------------------------------- */

/* The reference's palette, exactly (#f2f5fa, #45d6ff, #7fb8f0, ...). */
const RgbaCol kColWhite    = {242, 245, 250, 255};
const RgbaCol kColCyan     = {56, 199, 255, 255};
const RgbaCol kColMediaCy  = {69, 214, 255, 255};
const RgbaCol kColIcyBlue  = {91, 200, 255, 255};
const RgbaCol kColSoftBlu  = {158, 197, 235, 255};
const RgbaCol kColTagBlue  = {127, 184, 240, 255};
const RgbaCol kColTagGray  = {180, 188, 198, 255};
const RgbaCol kColMediaSub = {203, 210, 220, 255};
const RgbaCol kColMediaTme = {212, 219, 228, 255};
const RgbaCol kColAmber    = {255, 179, 71, 255};
const RgbaCol kColRed      = {239, 68, 68, 255};
const RgbaCol kColDivider  = {80, 125, 175, 105};
const RgbaCol kColProgTrk  = {36, 56, 78, 175};
const RgbaCol kColTileBg   = {16, 28, 46, 235};
const RgbaCol kColTileRim  = {68, 112, 160, 180};

/* The reference's own layer is 536 x 520 at panel 1244,88 -- the whole right
 * wing. Its pages are drawn in that layer's pixels, 1:1; this frame only keeps
 * the numbers honest if a profile ever asks for another rect, in which case
 * everything scales together and stays centred. */
struct RwFrame {
    double s = 1.0;      /* one reference pixel, in this layer's pixels */
    double ox = 0.0, oy = 0.0;

    int X(double v) const { return (int)std::lround(v * s + ox); }
    int Y(double v) const { return (int)std::lround(v * s + oy); }
    int L(double v) const { return (int)std::lround(v * s); }
    uint32_t cap(double size) const
    {
        return (uint32_t)std::max(8.0, std::round(0.72 * size * s));
    }
    uint32_t han(double size) const { return (uint32_t)std::max(9.0, std::round(size * s)); }
};

const double kRwW = 536.0, kRwH = 520.0;

RwFrame rw_frame(uint32_t w, uint32_t h)
{
    RwFrame f;
    f.s = std::min((double)w / kRwW, (double)h / kRwH);
    if (f.s > 1.0)
        f.s = 1.0;
    f.ox = ((double)w - kRwW * f.s) * 0.5;
    f.oy = ((double)h - kRwH * f.s) * 0.5;
    return f;
}

double smoothstep01(double e0, double e1, double x)
{
    double t = (x - e0) / (e1 - e0);
    t = t < 0.0 ? 0.0 : (t > 1.0 ? 1.0 : t);
    return t * t * (3.0 - 2.0 * t);
}

/* One run of text, rasterised once and kept as a small tile: the reference
 * draws every reading seven times (six shadow passes and the ink), so the
 * glyphs are fetched once and only blended seven times. */
struct InkMask {
    std::vector<uint8_t> a;
    int w = 0, h = 0;
    int x0 = 0, y0 = 0;
};

InkMask text_ink(uint32_t w, uint32_t h, const std::string &text, int x, int baseline,
                 uint32_t cap, uint32_t han, TextAlign align)
{
    InkMask ink;
    if (text.empty() || cap == 0 || w == 0 || h == 0)
        return ink;
    const uint32_t tw = han ? overlay_run_width_scaled(text.c_str(), cap, han)
                            : overlay_text_width(text.c_str(), cap);
    int pen = x;
    if (align == kAlignCenter)
        pen = x - (int)tw / 2;
    else if (align == kAlignRight)
        pen = x - (int)tw;
    if (pen < 0)
        pen = 0;

    std::vector<uint8_t> mask((size_t)w * h, 0);
    if (han) {
        overlay_put_run_scaled(&mask, w, h, (uint32_t)pen, baseline, cap, han, text.c_str());
    } else {
        const int top = std::max(0, baseline - (int)cap);
        overlay_put_text(&mask, w, h, text.c_str(), (uint32_t)pen, (uint32_t)top, cap);
    }

    int mx0 = (int)w, mx1 = -1, my0 = (int)h, my1 = -1;
    for (int y = 0; y < (int)h; y++) {
        for (int xi = 0; xi < (int)w; xi++) {
            if (!mask[(size_t)y * w + xi])
                continue;
            if (xi < mx0) mx0 = xi;
            if (xi > mx1) mx1 = xi;
            if (y < my0) my0 = y;
            if (y > my1) my1 = y;
        }
    }
    if (mx1 < mx0)
        return ink;

    const int pad = 3;
    mx0 = std::max(0, mx0 - pad);
    my0 = std::max(0, my0 - pad);
    mx1 = std::min((int)w - 1, mx1 + pad);
    my1 = std::min((int)h - 1, my1 + pad);
    ink.w = mx1 - mx0 + 1;
    ink.h = my1 - my0 + 1;
    ink.x0 = mx0;
    ink.y0 = my0;
    ink.a.assign((size_t)ink.w * ink.h, 0);
    for (int y = 0; y < ink.h; y++) {
        for (int xi = 0; xi < ink.w; xi++) {
            ink.a[(size_t)y * ink.w + xi] = mask[(size_t)(my0 + y) * w + (mx0 + xi)];
        }
    }
    return ink;
}

void ink_blend(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, const InkMask &ink,
               int dx, int dy, RgbaCol c)
{
    if (ink.w <= 0 || c.a == 0)
        return;
    for (int y = 0; y < ink.h; y++) {
        const int py = ink.y0 + y + dy;
        if (py < 0 || py >= (int)h)
            continue;
        for (int x = 0; x < ink.w; x++) {
            const uint8_t v = ink.a[(size_t)y * ink.w + x];
            if (!v)
                continue;
            blend_px(rgba, w, h, ink.x0 + x + dx, py, c.r, c.g, c.b,
                     (uint8_t)((int)v * (int)c.a / 255));
        }
    }
}

/* The reference's text weight: a far pass, a near one, then a four-way ring at
 * 130, all in near-black -- what lets its readings sit straight on the gauge
 * face with nothing behind them. */
void rgba_text_bold(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                    const std::string &text, int x, int baseline, uint32_t cap,
                    uint32_t han, RgbaCol col, TextAlign align)
{
    const InkMask ink = text_ink(w, h, text, x, baseline, cap, han, align);
    if (ink.w <= 0)
        return;
    static const struct { int dx, dy; uint8_t a; } kShadow[] = {
        {2, 2, 115}, {1, 1, 165}, {-1, 0, 130}, {1, 0, 130}, {0, -1, 130}, {0, 1, 130}
    };
    for (const auto &p : kShadow)
        ink_blend(rgba, w, h, ink, p.dx, p.dy, {0, 2, 6, p.a});
    ink_blend(rgba, w, h, ink, 0, 0, col);
}

/* BMW's '/' slash on the trailing edge: the top row reaches furthest right and
 * every row below steps back a pixel, with a one-pixel dark cut along that
 * edge so the fill keeps an edge over a picture. */
void rgba_slant_bar(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                    int x0, int y, int bw, int bh, int fill_w, RgbaCol c)
{
    if (bw <= 0 || bh <= 0 || fill_w <= 0)
        return;
    const int max_w = std::min(bw, std::max(1, fill_w));
    for (int row = 0; row < bh; row++) {
        const int py = y + row;
        if (py < 0 || py >= (int)h)
            continue;
        const int end = std::min(x0 + bw, std::max(x0 + 1, x0 + max_w - row));
        for (int px = std::max(0, x0); px < std::min((int)w, end); px++)
            blend_px(rgba, w, h, px, py, c.r, c.g, c.b, c.a);
        if (end >= x0 && end < (int)w) {
            const uint8_t a = (*rgba)[((size_t)py * w + (size_t)end) * 4 + 3];
            if (a < 220)
                blend_px(rgba, w, h, end, py, 2, 6, 12, 220);
        }
    }
}

/* The right wing's own contour, measured by the reference on a live G30
 * KOMBI4 and used there as the alpha of the artwork wash: two vertical
 * polylines (y -> x) along the inner boomerang seam and the outer bezel, and
 * one horizontal (x -> y) along the eyebrow's top edge. Panel pixels -- the
 * layer is placed at 1244,88, so these are read in the panel's own space. */
struct WingPoint { double a, b; };

const WingPoint kWingTopY[] = {
    {1245, 91}, {1295, 94}, {1350, 99}, {1390, 104}, {1430, 110},
    {1470, 116}, {1508, 123}, {1545, 134}, {1585, 151}, {1625, 177},
    {1665, 210}, {1702, 240}, {1740, 285}, {1762, 325}, {1772, 358},
};
const WingPoint kWingOuterX[] = {
    {91, 1390}, {104, 1390}, {116, 1470}, {123, 1508}, {134, 1545},
    {151, 1585}, {177, 1625}, {210, 1665}, {240, 1702}, {275, 1734},
    {305, 1756}, {335, 1769}, {360, 1772}, {385, 1768}, {410, 1759},
    {445, 1741}, {485, 1717}, {525, 1690}, {560, 1660}, {585, 1633},
    {599, 1612},
};
const WingPoint kWingInnerX[] = {
    {91, 1245}, {104, 1249}, {117, 1255}, {122, 1356}, {136, 1372},
    {164, 1392}, {205, 1417}, {250, 1444}, {295, 1471}, {335, 1496},
    {360, 1505}, {380, 1504}, {415, 1493}, {460, 1476}, {520, 1455},
    {575, 1437}, {599, 1430},
};
const double kWingBottomY = 599.0;

/* Piecewise linear lookup, the reference's pwl(): hold the ends, interpolate
 * between neighbours. */
template <size_t N>
double wing_pwl(const WingPoint (&pts)[N], double x)
{
    if (x <= pts[0].a)
        return pts[0].b;
    if (x >= pts[N - 1].a)
        return pts[N - 1].b;
    for (size_t i = 1; i < N; i++) {
        if (x <= pts[i].a) {
            const double t = (x - pts[i - 1].a) / (pts[i].a - pts[i - 1].a);
            return pts[i - 1].b + (pts[i].b - pts[i - 1].b) * t;
        }
    }
    return pts[N - 1].b;
}

/* The reference's buildStockBackdrop, ported line for line: the artwork is
 * smoothed once with a 3x3 kernel, zoomed over a 524 px square centred on the
 * Power % gauge face (world 1552,344), and written across the whole wing at
 * 98/255 -- clipped by the three polylines above, not by a rounded card. A
 * compact elliptical shadow (124 x 148 at layer 220,252) pools behind the
 * cover and the readings only, never over the outer bezel. */
void fill_wing_backdrop(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                        const uint8_t *cov, uint32_t side, int ox, int oy)
{
    /* cov may be null: the media source ships no artwork far more often than
     * it does, and the wash is the page's only body -- without it the title
     * and the rail hang in the dark. The same contour then carries a cool
     * gradient instead of the artwork, so the widget always reads as a wing. */
    if (w < 8 || h < 8 || (cov && side < 4))
        return;
    std::vector<uint8_t> blur;
    if (cov)
        blur.resize((size_t)side * side * 3);
    for (uint32_t y = 0; cov && y < side; y++) {
        const uint32_t ym = y ? y - 1u : 0u;
        const uint32_t yp = (y + 1u < side) ? y + 1u : side - 1u;
        for (uint32_t x = 0; x < side; x++) {
            const uint32_t xm = x ? x - 1u : 0u;
            const uint32_t xp = (x + 1u < side) ? x + 1u : side - 1u;
            uint32_t r = 0, g = 0, b = 0;
            for (uint32_t ry = 0; ry < 3; ry++) {
                const uint32_t row = (ry == 0 ? ym : (ry == 1 ? y : yp)) * side;
                for (uint32_t cp = 0; cp < 3; cp++) {
                    const uint32_t col = cp == 0 ? xm : (cp == 1 ? x : xp);
                    const uint8_t *sp = &cov[((size_t)row + col) * 4];
                    r += sp[0];
                    g += sp[1];
                    b += sp[2];
                }
            }
            uint8_t *o = &blur[((size_t)y * side + x) * 3];
            o[0] = (uint8_t)(r / 9u);
            o[1] = (uint8_t)(g / 9u);
            o[2] = (uint8_t)(b / 9u);
        }
    }

    const double art_w = 524.0;
    const double art_x0 = 1552.0 - 262.0;   /* world, left edge of the artwork */
    const double art_y0 = 344.0 - 262.0;
    const double span = ((double)side - 1.0) / art_w;
    const double lim = (double)side - 1.0;
    const double vx = 220.0, vy = 252.0;    /* layer-local shadow centre */
    const double rx_vig = 124.0, ry_vig = 148.0;

    for (uint32_t y = 0; y < h; y++) {
        const double wy = (double)oy + (double)y;
        const bool in_band = wy >= 91.0 && wy <= kWingBottomY;
        const double bot_aa = in_band ? smoothstep01(kWingBottomY, kWingBottomY - 3.0, wy) : 0.0;
        const double inner_x = in_band ? wing_pwl(kWingInnerX, wy) : 9999.0;
        const double outer_x = in_band ? wing_pwl(kWingOuterX, wy) : -1.0;
        const double fade_lo = inner_x - 1.5;
        const double fade_hi = inner_x + 2.0;
        const double vdy = ((double)y - vy) / ry_vig;
        for (uint32_t x = 0; x < w; x++) {
            const double wx = (double)ox + (double)x;
            double ar = 0.0, ag = 0.0, ab = 0.0, art_a = 0.0;
            if (in_band && wx >= fade_lo && wx <= outer_x) {
                const double top_y = wing_pwl(kWingTopY, wx);
                if (wy >= top_y) {
                    const double top_aa = smoothstep01(top_y, top_y + 3.0, wy);
                    const double right_aa = smoothstep01(outer_x, outer_x - 3.0, wx);
                    const double inner_fade = smoothstep01(fade_lo, fade_hi, wx);
                    const double mask = top_aa * bot_aa * right_aa * inner_fade;
                    if (!cov) {
                        /* No artwork: a slate gradient, lighter at the top of
                         * the wing and going to near-black at its foot. */
                        const double t = std::min(1.0, std::max(0.0, ((double)y - 80.0) / 380.0));
                        ar = 34.0 - 20.0 * t;
                        ag = 50.0 - 34.0 * t;
                        ab = 82.0 - 56.0 * t;
                        art_a = 132.0 * mask;
                    } else if (mask > 0.005) {
                        const double sx = std::min(lim, std::max(0.0, (wx - art_x0) * span));
                        const double sy = std::min(lim, std::max(0.0, (wy - art_y0) * span));
                        const uint32_t ix0 = (uint32_t)sx, iy0 = (uint32_t)sy;
                        const uint32_t ix1 = std::min(side - 1, ix0 + 1u);
                        const uint32_t iy1 = std::min(side - 1, iy0 + 1u);
                        const double fx = sx - (double)ix0, fy = sy - (double)iy0;
                        const uint8_t *p00 = &blur[((size_t)iy0 * side + ix0) * 3];
                        const uint8_t *p10 = &blur[((size_t)iy0 * side + ix1) * 3];
                        const uint8_t *p01 = &blur[((size_t)iy1 * side + ix0) * 3];
                        const uint8_t *p11 = &blur[((size_t)iy1 * side + ix1) * 3];
                        const double w00 = (1.0 - fx) * (1.0 - fy), w10 = fx * (1.0 - fy);
                        const double w01 = (1.0 - fx) * fy, w11 = fx * fy;
                        ar = p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11;
                        ag = p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11;
                        ab = p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11;
                        art_a = 98.0 * mask;
                    }
                }
            }

            const double vdx = ((double)x - vx) / rx_vig;
            const double v_dist = std::sqrt(vdx * vdx + vdy * vdy);
            const double vig = (v_dist < 1.0 && wx >= 1276.0) ? smoothstep01(1.0, 0.25, v_dist) : 0.0;
            if (art_a <= 0.5 && vig <= 0.005)
                continue;

            const double art_dim = 1.0 - 0.72 * vig;
            const double d_art = (art_a / 255.0) * art_dim;
            const double dark = 0.46 * vig;
            const double out_a = dark + d_art * (1.0 - dark);
            if (out_a <= 0.002)
                continue;

            const double sr = (4.0 * dark + ar * d_art * (1.0 - dark)) / out_a;
            const double sg = (7.0 * dark + ag * d_art * (1.0 - dark)) / out_a;
            const double sb = (12.0 * dark + ab * d_art * (1.0 - dark)) / out_a;
            uint8_t *dst = &(*rgba)[((size_t)y * w + x) * 4];
            dst[0] = (uint8_t)std::min(255.0, sr + 0.5);
            dst[1] = (uint8_t)std::min(255.0, sg + 0.5);
            dst[2] = (uint8_t)std::min(255.0, sb + 0.5);
            dst[3] = (uint8_t)std::min(255.0, out_a * 255.0 + 0.5);
        }
    }
}


static void draw_bc_glass_card(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                               const RwFrame &f, double lx, double ly, double lw, double lh)
{
    const int cx = f.X(lx);
    const int cy = f.Y(ly);
    const int cw = f.L(lw);
    const int ch = f.L(lh);
    rgba_fill_round_rect(rgba, w, h, cx, cy, (double)cw, (double)ch,
                         18.0 * f.s, {10, 18, 32, 212});
    rgba_fill_round_rect(rgba, w, h, cx + f.L(10), cy + f.L(3),
                         (double)(cw - f.L(20)), (double)std::max(3, f.L(10)),
                         6.0 * f.s, {165, 215, 255, 24});
    rgba_stroke_round_rect(rgba, w, h, cx, cy, (double)cw, (double)ch,
                           18.0 * f.s, std::max(1, f.L(2)), {92, 148, 210, 170});
}

void draw_oem_trip_rgba(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, const BcData &d)
{
    const RwFrame f = rw_frame(w, h);
    const int mid_x = f.X(194);
    const int left_x = f.X(48);
    const int right_x = f.X(340);
    const int full_w = right_x - left_x;

    /* Single trip-card-style frosted liquid-glass panel, centered vertically in the right dial. */
    draw_bc_glass_card(rgba, w, h, f, 32, 136, 324, 294);

    rgba_text_bold(rgba, w, h, "行车电脑", mid_x, f.Y(164), f.cap(21), f.han(21),
                   kColTagGray, kAlignCenter);
    rgba_fill_rect(rgba, w, h, left_x, f.Y(178), full_w, 2, kColDivider);
    rgba_fill_rect(rgba, w, h, mid_x - f.L(32), f.Y(178), f.L(64), 2, {56, 199, 255, 225});

    char ev_str[32] = "-- km";
    if (d.ev_range_km >= 0)
        std::snprintf(ev_str, sizeof ev_str, "%d km", d.ev_range_km);

    char fuel_range_str[32] = "-- km";
    if (d.range_km >= 0)
        std::snprintf(fuel_range_str, sizeof fuel_range_str, "%d km", d.range_km);

    char elec_str[32] = "-- kWh/100";
    if (d.elec_x10 >= 0)
        std::snprintf(elec_str, sizeof elec_str, "%d.%d kWh/100", d.elec_x10 / 10, d.elec_x10 % 10);

    char fuel_str[32] = "-- L/100";
    if (d.fuel_x10 >= 0)
        std::snprintf(fuel_str, sizeof fuel_str, "%d.%d L/100", d.fuel_x10 / 10, d.fuel_x10 % 10);

    char dist_str[32] = "-- km";
    if (d.trip_km_x10 >= 0)
        std::snprintf(dist_str, sizeof dist_str, "%d.%d km", d.trip_km_x10 / 10, d.trip_km_x10 % 10);

    char dur_str[32] = "--";
    if (d.drive_min >= 0)
        std::snprintf(dur_str, sizeof dur_str, "%dh %02dm", d.drive_min / 60, d.drive_min % 60);

    char spd_str[32] = "-- km/h";
    if (d.trip_km_x10 > 0 && d.drive_min > 0) {
        const int avg = (d.trip_km_x10 * 6 + d.drive_min / 2) / d.drive_min;
        std::snprintf(spd_str, sizeof spd_str, "%d km/h", avg);
    }

    const bool has_ev = (d.ev_range_km >= 0 || d.elec_x10 >= 0);
    const bool has_ice = (d.fuel_x10 >= 0 || (d.range_km >= 0 && d.range_km != d.ev_range_km));
    const bool is_phev = has_ev && has_ice;
    const bool is_bev = has_ev && !is_phev;

    auto cell = [&](const char *lbl, const char *val, int x, double y, TextAlign align,
                    RgbaCol vc, double vsize) {
        rgba_text_bold(rgba, w, h, lbl, x, f.Y(y), f.cap(18), f.han(18), kColTagBlue, align);
        rgba_text_bold(rgba, w, h, val, x, f.Y(y + 38), f.cap(vsize), f.han(vsize), vc, align);
    };

    rgba_fill_rect(rgba, w, h, left_x, f.Y(264), full_w, 1, {82, 134, 192, 70});
    rgba_fill_rect(rgba, w, h, left_x, f.Y(344), full_w, 1, {82, 134, 192, 70});

    if (is_bev) {
        cell("平均电耗", elec_str, left_x, 198, kAlignLeft, kColWhite, 24);
        cell("纯电续航", ev_str, right_x, 198, kAlignRight, kColCyan, 32);
        cell("行驶里程", dist_str, left_x, 278, kAlignLeft, kColWhite, 30);
        cell("行驶时间", dur_str, right_x, 278, kAlignRight, kColWhite, 30);
        rgba_text_bold(rgba, w, h, "平均车速", left_x, f.Y(388), f.cap(20), f.han(20),
                       kColTagBlue, kAlignLeft);
        rgba_text_bold(rgba, w, h, spd_str, right_x, f.Y(390), f.cap(32), f.han(32),
                       kColWhite, kAlignRight);
    } else if (is_phev) {
        cell("平均油耗", fuel_str, left_x, 198, kAlignLeft, kColWhite, 25);
        cell("平均电耗", elec_str, right_x, 198, kAlignRight, kColCyan, 23);
        cell("燃油续航", fuel_range_str, left_x, 278, kAlignLeft, kColWhite, 30);
        cell("纯电续航", ev_str, right_x, 278, kAlignRight, kColCyan, 30);
        cell("行驶里程", dist_str, left_x, 358, kAlignLeft, kColWhite, 30);
        cell("行驶时间", dur_str, right_x, 358, kAlignRight, kColWhite, 30);
    } else {
        cell("平均油耗", fuel_str, left_x, 198, kAlignLeft, kColWhite, 26);
        cell("燃油续航", fuel_range_str, right_x, 198, kAlignRight, kColCyan, 32);
        cell("行驶里程", dist_str, left_x, 278, kAlignLeft, kColWhite, 30);
        cell("行驶时间", dur_str, right_x, 278, kAlignRight, kColWhite, 30);
        rgba_text_bold(rgba, w, h, "平均车速", left_x, f.Y(388), f.cap(20), f.han(20),
                       kColTagBlue, kAlignLeft);
        rgba_text_bold(rgba, w, h, spd_str, right_x, f.Y(390), f.cap(32), f.han(32),
                       kColWhite, kAlignRight);
    }
}

void draw_oem_energy_rgba(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, const BcData &d)
{
    /* BMW iDrive 7 OEM right-dial Consumption gauge (upright orientation matching photo):
     *   - Vertical right-convex arc (`)` bracket): `0` at BOTTOM -> `60` (EV) / `30` (ICE) at TOP
     *   - Fills upward from `0` (bottom) toward `60` (top)
     *   - Scale numbers `60, 40, 20, 0` on the LEFT (inner) side of the arc
     *   - White average tick line + `Ø xx.x` on the RIGHT (outer) side of the arc
     *   - Large `xx.x` + `kWh/` + `100km` centered on the LEFT of the arc. */
    const RwFrame f = rw_frame(w, h);
    const bool has_ev = (d.ev_range_km >= 0 || d.elec_x10 >= 0 || d.hv_soc >= 0 ||
                         d.drive_pct >= 0 || d.recup_pct >= 0);

    /* No background card/glow: draw the consumption gauge directly over the right dial. */

    const double scale_max = has_ev ? 60.0 : 30.0;
    double avg_val = -1.0;
    if (has_ev && d.elec_x10 >= 0)
        avg_val = (double)d.elec_x10 / 10.0;
    else if (!has_ev && d.fuel_x10 >= 0)
        avg_val = (double)d.fuel_x10 / 10.0;

    const int raw_dp = d.drive_pct >= 0 ? std::max(0, std::min(100, d.drive_pct)) : 0;
    const int raw_rp = d.recup_pct >= 0 ? std::max(0, std::min(100, d.recup_pct)) : 0;
    const int dp = (raw_dp == raw_rp) ? 0 : raw_dp;
    const int rp = (raw_dp == raw_rp) ? 0 : raw_rp;
    double live_val = avg_val;
    bool ev_regen = false;
    if (has_ev) {
        if (rp > dp && rp > 0) {
            live_val = 0.0;
            ev_regen = true;
        } else if (d.inst_elec_x10 >= 0) {
            live_val = std::min(scale_max, (double)d.inst_elec_x10 / 10.0);
        } else if (dp > 0) {
            live_val = std::min(scale_max, (double)dp * 0.6);
        }
    } else if (d.inst_fuel_x10 >= 0) {
        live_val = std::min(scale_max, (double)d.inst_fuel_x10 / 10.0);
    }

    /* Vertical right-convex arc parameterized by t in [0, 1]:
     * t=0 at BOTTOM (y=352, "0"), t=1 at TOP (y=148, "60"/"30"). */
    const double y_bot = 352.0;
    const double y_top = 148.0;
    auto arc_y = [&](double t) -> double {
        return y_bot - (y_bot - y_top) * t;
    };
    auto arc_cx = [&](double t) -> double {
        if (t <= 0.42) {
            double u = t / 0.42;
            return 246.0 + 58.0 * std::sin(u * 1.5707963);
        }
        double u = (t - 0.42) / 0.58;
        return 304.0 - 86.0 * (1.0 - std::cos(u * 1.5707963));
    };
    const double bar_half_w = 13.5;

    const double target_fill_t = (live_val >= 0.0) ? std::max(0.0, std::min(1.0, live_val / scale_max)) : 0.0;
    static double s_smooth_fill_t = -1.0;
    static int64_t s_smooth_ms = 0;
    const int64_t now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                               std::chrono::steady_clock::now().time_since_epoch()).count();
    if (s_smooth_fill_t < 0.0 || s_smooth_ms <= 0 || now_ms < s_smooth_ms || (now_ms - s_smooth_ms) > 1500) {
        s_smooth_fill_t = target_fill_t;
    } else {
        const double dt_s = std::min(0.25, std::max(0.005, (double)(now_ms - s_smooth_ms) * 0.001));
        const double alpha = 1.0 - std::exp(-dt_s / 0.14);
        s_smooth_fill_t += (target_fill_t - s_smooth_fill_t) * alpha;
        if (std::fabs(target_fill_t - s_smooth_fill_t) < 0.002)
            s_smooth_fill_t = target_fill_t;
    }
    s_smooth_ms = now_ms;
    const double fill_t = s_smooth_fill_t;
    const double avg_t = (avg_val >= 0.0) ? std::max(0.0, std::min(1.0, avg_val / scale_max)) : -1.0;

    const int x_lo = std::max(0, f.X(196));
    const int x_hi = std::min((int)w - 1, f.X(332));
    const int y_lo = std::max(0, f.Y(142));
    const int y_hi = std::min((int)h - 1, f.Y(358));

    for (int py = y_lo; py <= y_hi; py++) {
        const double ly = ((double)py - f.oy) / f.s;
        const double t = (y_bot - ly) / (y_bot - y_top);
        if (t < -0.015 || t > 1.015)
            continue;
        const double tc = std::max(0.0, std::min(1.0, t));
        const double cx = arc_cx(tc);
        const bool is_cap = (t >= -0.013 && t <= 0.013) || (t >= 0.987 && t <= 1.013);
        const bool is_avg_line = (avg_t >= 0.0 && std::fabs(t - avg_t) <= 0.015);
        const bool is_tick_line = (std::fabs(t - 1.0 / 3.0) <= 0.007 || std::fabs(t - 2.0 / 3.0) <= 0.007);

        for (int px = x_lo; px <= x_hi; px++) {
            const double lx = ((double)px - f.ox) / f.s;
            const double dx = lx - cx;
            if (is_cap) {
                /* Top/bottom horizontal white bracket caps */
                if (lx >= cx - bar_half_w - 5.0 && lx <= cx + bar_half_w + 2.0)
                    blend_px(rgba, w, h, px, py, 225, 234, 245, 235);
                continue;
            }
            if (t < 0.0 || t > 1.0)
                continue;

            if (is_avg_line && lx >= cx - bar_half_w && lx <= cx + bar_half_w + 6.0) {
                blend_px(rgba, w, h, px, py, 255, 255, 255, 255);
            } else if (dx >= bar_half_w && dx <= bar_half_w + 2.0) {
                /* Outer (RIGHT) bright white contour rail */
                blend_px(rgba, w, h, px, py, 225, 234, 245, 235);
            } else if (dx >= -bar_half_w && dx < bar_half_w) {
                if (is_tick_line && dx >= bar_half_w - 7.0) {
                    blend_px(rgba, w, h, px, py, 195, 210, 228, 210);
                } else if (ev_regen && t <= std::max(0.08, std::min(0.38, (double)rp * 0.004))) {
                    blend_px(rgba, w, h, px, py, 52, 232, 98, 240);
                } else if (t <= fill_t && fill_t > 0.0) {
                    const RgbaCol fc = has_ev ? RgbaCol{56, 178, 246, 238} : RgbaCol{245, 166, 56, 238};
                    blend_px(rgba, w, h, px, py, fc.r, fc.g, fc.b, fc.a);
                } else {
                    blend_px(rgba, w, h, px, py, 26, 36, 52, 175);
                }
            }
        }
    }

    /* White `Ø xx.x` average readout on the RIGHT (outer) side of the arc */
    if (avg_t >= 0.0) {
        char avg_buf[24];
        std::snprintf(avg_buf, sizeof avg_buf, "%.1f", avg_val);
        const int ox = f.X(arc_cx(avg_t) + bar_half_w + 15.0);
        const int oy = f.Y(arc_y(avg_t));
        const double r_out = std::max(4.5, 5.5 * f.s);
        const double r_in = std::max(2.8, 3.6 * f.s);
        const int gx0 = std::max(0, (int)std::floor(ox - r_out - 2));
        const int gx1 = std::min((int)w - 1, (int)std::ceil(ox + r_out + 2));
        const int gy0 = std::max(0, (int)std::floor(oy - r_out - 2));
        const int gy1 = std::min((int)h - 1, (int)std::ceil(oy + r_out + 2));
        for (int py = gy0; py <= gy1; py++) {
            for (int px = gx0; px <= gx1; px++) {
                const double dx = (double)px + 0.5 - (double)ox;
                const double dy = (double)py + 0.5 - (double)oy;
                const double dist = std::sqrt(dx * dx + dy * dy);
                if ((dist >= r_in && dist <= r_out) ||
                    (std::fabs(dx + dy) <= 1.1 * f.s && dist <= r_out + 1.5))
                    blend_px(rgba, w, h, px, py, 240, 246, 255, 245);
            }
        }
        rgba_text_bold(rgba, w, h, avg_buf, ox + f.L(10), oy + f.L(7),
                       f.cap(21), f.han(21), kColWhite, kAlignLeft);
    }

    /* Scale numbers `0, 20, 40, 60` (`0, 10, 20, 30` ICE) on the LEFT (inner) side of the arc */
    const char *ticks[4] = {
        "0", has_ev ? "20" : "10", has_ev ? "40" : "20", has_ev ? "60" : "30"
    };
    for (int i = 0; i < 4; i++) {
        const double tt = (double)i / 3.0;
        const double extra = (i == 0 || i == 3) ? 13.0 : 11.0;
        const int tx = f.X(arc_cx(tt) - bar_half_w - extra);
        const int ty = f.Y(arc_y(tt) + 6.0);
        rgba_text_bold(rgba, w, h, ticks[i], tx, ty, f.cap(17), f.han(17),
                       RgbaCol{220, 228, 240, 240}, kAlignRight);
    }

    /* Hero consumption readout centered on the LEFT of the arc (matches `8.5 / kWh/ / 100km` in photo) */
    char hero_val[16] = "--";
    if (live_val >= 0.0)
        std::snprintf(hero_val, sizeof hero_val, "%.1f", live_val);
    rgba_text_bold(rgba, w, h, hero_val, f.X(158), f.Y(246), f.cap(35), f.han(35),
                   ev_regen ? RgbaCol{52, 232, 98, 255} : kColWhite, kAlignCenter);
    rgba_text_bold(rgba, w, h, has_ev ? "kWh/" : "L/", f.X(158), f.Y(270),
                   f.cap(17), f.han(17), RgbaCol{225, 234, 246, 245}, kAlignCenter);
    rgba_text_bold(rgba, w, h, "100km", f.X(158), f.Y(290),
                   f.cap(17), f.han(17), RgbaCol{225, 234, 246, 245}, kAlignCenter);

    /* Compact footer (HV SOC + Range, or Fuel Range) */
    if (has_ev) {
        char bot_buf[48] = "";
        if (d.hv_soc >= 0 && d.ev_range_km >= 0)
            std::snprintf(bot_buf, sizeof bot_buf, "电量 %d%%  |  %d km", d.hv_soc, d.ev_range_km);
        else if (d.ev_range_km >= 0)
            std::snprintf(bot_buf, sizeof bot_buf, "续航 %d km", d.ev_range_km);
        if (bot_buf[0])
            rgba_text_bold(rgba, w, h, bot_buf, f.X(226), f.Y(394), f.cap(18), f.han(18),
                           kColCyan, kAlignCenter);
    } else if (d.range_km >= 0) {
        char bot_buf[32];
        std::snprintf(bot_buf, sizeof bot_buf, "燃油续航 %d km", d.range_km);
        rgba_text_bold(rgba, w, h, bot_buf, f.X(216), f.Y(404), f.cap(18), f.han(18),
                       kColCyan, kAlignCenter);
    }
}

int corner_severity(const BcData &d, int i)
{
    const int p = d.press_kpa[i];
    const int tgt = d.target_kpa[i];
    const int tc = d.temp_c[i];
    if (d.warn[i]) {
        if (p > 0 && (p < 150 || (tgt > 0 && tgt - p >= 45)))
            return 3; /* red */
        return 2; /* amber */
    }
    if (p > 0) {
        const int def = tgt > 0 ? (tgt - p) : 0;
        if (p < 150 || def >= 45)
            return 3;
        if (p < 180 || def >= 25)
            return 2;
    }
    if (tc > -99) {
        if (tc >= 85)
            return 3;
        if (tc >= 70)
            return 2;
    }
    return (p > 0 || tc > -99) ? 1 : 0; /* 1 = ok, 0 = none */
}

void draw_oem_tpms_rgba(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, const BcData &d)
{
    /* The reference's tire page: a caption over a printed rule, then its own
     * top-down chassis between two columns of wheel readings -- label, pressure,
     * temperature, each on the column's edge. A wheel that is off turns its own
     * column amber or red and puts a banner over the caption, which is the one
     * thing this page adds to the reference: it carries the warning as text. */
    const RwFrame f = rw_frame(w, h);
    const int mid_x = f.X(198);
    const int left_x = f.X(42);
    const int right_x = f.X(354);
    const int banner_x = f.X(48);
    const int banner_w = f.L(300);

    int worst = 0, worst_i = -1;
    for (int i = 0; i < 4; i++) {
        const int sev = corner_severity(d, i);
        if (sev > worst) {
            worst = sev;
            worst_i = i;
        }
    }
    const bool alert = (worst >= 2 && worst_i >= 0);

    const int car_w = f.L(58);
    const int car_h = f.L(148);
    const int car_x = mid_x - car_w / 2;

    auto wheel_block = [&](int top_y, int front_row, int rear_row) {
        /* Sculpted top-down BMW sedan silhouette: tapered body, side mirrors,
         * windshield/roof/rear glasshouse, axles, and glowing rim. */
        const double cx_mid = (double)car_x + (double)car_w * 0.5;
        const int px0 = std::max(0, car_x - f.L(10));
        const int px1 = std::min((int)w - 1, car_x + car_w + f.L(10));
        const int py0 = std::max(0, top_y - f.L(4));
        const int py1 = std::min((int)h - 1, top_y + car_h + f.L(4));
        auto half_body = [&](double t) -> double {
            /* t in [0..1] front nose -> rear tail */
            double base = (double)car_w * 0.5;
            if (t < 0.14) return base * (0.58 + 0.42 * std::sin((t / 0.14) * 1.5707963));
            if (t > 0.88) return base * (0.64 + 0.36 * std::sin(((1.0 - t) / 0.12) * 1.5707963));
            if (t >= 0.30 && t <= 0.68) return base * 0.96; /* subtle waist */
            return base;
        };
        for (int py = py0; py <= py1; py++) {
            const double t = ((double)py - (double)top_y) / (double)std::max(1, car_h);
            if (t < 0.0 || t > 1.0) continue;
            const double hw = half_body(t);
            for (int px = px0; px <= px1; px++) {
                const double dx = std::fabs((double)px + 0.5 - cx_mid);
                if (dx <= hw) {
                    const bool rim = (dx >= hw - std::max(1.2, 2.0 * f.s)) || (t <= 0.025) || (t >= 0.975);
                    if (rim) {
                        blend_px(rgba, w, h, px, py, 108, 174, 238, 225);
                    } else {
                        const uint8_t shade = (uint8_t)(20 + (int)(18.0 * (1.0 - dx / std::max(1.0, hw))));
                        blend_px(rgba, w, h, px, py, shade, (uint8_t)(shade + 16), (uint8_t)(shade + 36), 232);
                    }
                }
            }
        }
        /* Side mirrors */
        const int mirror_y = top_y + f.L(44);
        rgba_fill_round_rect(rgba, w, h, car_x - f.L(8), mirror_y, (double)f.L(9), (double)f.L(6), 3.0 * f.s, {96, 158, 222, 215});
        rgba_fill_round_rect(rgba, w, h, car_x + car_w - f.L(1), mirror_y, (double)f.L(9), (double)f.L(6), 3.0 * f.s, {96, 158, 222, 215});
        /* Hood contour lines */
        const int hood_y = top_y + f.L(10);
        const int hood_h = f.L(26);
        rgba_fill_rect(rgba, w, h, (int)(cx_mid - 11.0 * f.s), hood_y, std::max(1, f.L(1)), hood_h, {108, 174, 238, 85});
        rgba_fill_rect(rgba, w, h, (int)(cx_mid + 11.0 * f.s), hood_y, std::max(1, f.L(1)), hood_h, {108, 174, 238, 85});
        /* Windshield, panoramic roof & rear glass */
        rgba_fill_round_rect(rgba, w, h, car_x + f.L(8), top_y + f.L(38), car_w - f.L(16), f.L(74),
                             10.0 * f.s, {8, 14, 26, 238});
        rgba_stroke_round_rect(rgba, w, h, car_x + f.L(8), top_y + f.L(38), car_w - f.L(16), f.L(74),
                               10.0 * f.s, std::max(1, f.L(1)), {82, 138, 198, 175});
        rgba_fill_round_rect(rgba, w, h, car_x + f.L(12), top_y + f.L(56), car_w - f.L(24), f.L(34),
                             6.0 * f.s, {18, 32, 52, 220});
        /* Headlights & taillights accent */
        rgba_fill_rect(rgba, w, h, car_x + f.L(10), top_y + f.L(2), f.L(10), std::max(2, f.L(3)), {200, 232, 255, 220});
        rgba_fill_rect(rgba, w, h, car_x + car_w - f.L(20), top_y + f.L(2), f.L(10), std::max(2, f.L(3)), {200, 232, 255, 220});
        rgba_fill_rect(rgba, w, h, car_x + f.L(10), top_y + car_h - f.L(5), f.L(10), std::max(2, f.L(3)), {220, 62, 68, 210});
        rgba_fill_rect(rgba, w, h, car_x + car_w - f.L(20), top_y + car_h - f.L(5), f.L(10), std::max(2, f.L(3)), {220, 62, 68, 210});
        /* Axles */
        rgba_fill_rect(rgba, w, h, car_x - f.L(8), top_y + f.L(27), std::max(2, f.L(8)), std::max(2, f.L(3)),
                       {92, 142, 198, 180});
        rgba_fill_rect(rgba, w, h, car_x + car_w, top_y + f.L(27), std::max(2, f.L(8)), std::max(2, f.L(3)),
                       {92, 142, 198, 180});
        rgba_fill_rect(rgba, w, h, car_x - f.L(8), top_y + f.L(115), std::max(2, f.L(8)), std::max(2, f.L(3)),
                       {92, 142, 198, 180});
        rgba_fill_rect(rgba, w, h, car_x + car_w, top_y + f.L(115), std::max(2, f.L(8)), std::max(2, f.L(3)),
                       {92, 142, 198, 180});

        const int wx[4] = {car_x - f.L(13), car_x + car_w + f.L(2), car_x - f.L(13), car_x + car_w + f.L(2)};
        const int wy[4] = {top_y + f.L(14), top_y + f.L(14), top_y + f.L(102), top_y + f.L(102)};
        const int tx[4] = {left_x, right_x, left_x, right_x};
        const int ty[4] = {front_row, front_row, rear_row, rear_row};
        const char *keys[4] = {"左前", "右前", "左后", "右后"};

        for (int i = 0; i < 4; i++) {
            const int sev = corner_severity(d, i);
            const RgbaCol w_col = sev == 3 ? RgbaCol{239, 68, 68, 255}
                                : sev == 2 ? RgbaCol{255, 179, 71, 255}
                                : sev == 1 ? RgbaCol{56, 199, 255, 240}
                                           : RgbaCol{86, 104, 128, 185};
            if (sev >= 2) {
                const RgbaCol glow = sev == 3 ? RgbaCol{239, 68, 68, 95} : RgbaCol{255, 179, 71, 95};
                rgba_fill_round_rect(rgba, w, h, wx[i] - f.L(3), wy[i] - f.L(3), (double)f.L(17),
                                     (double)f.L(34), 5.0 * f.s, glow);
            }
            rgba_fill_round_rect(rgba, w, h, wx[i], wy[i], (double)f.L(11), (double)f.L(28), 3.0 * f.s, w_col);

            const TextAlign align = (i & 1) ? kAlignRight : kAlignLeft;
            const RgbaCol p_col = sev == 3 ? kColRed : (sev == 2 ? kColAmber : kColWhite);
            const RgbaCol t_col = (sev >= 2 && d.temp_c[i] >= 70) ? (sev == 3 ? kColRed : kColAmber) : kColSoftBlu;
            const RgbaCol l_col = (sev >= 2) ? p_col : kColTagBlue;

            char pbuf[24] = "-- bar";
            if (d.press_kpa[i] > 0) {
                const int tenths = (d.press_kpa[i] + 5) / 10;
                std::snprintf(pbuf, sizeof pbuf, "%d.%d bar", tenths / 10, tenths % 10);
            }
            char tbuf[24] = "--C";
            if (d.temp_c[i] > -99 && d.temp_c[i] < 160)
                std::snprintf(tbuf, sizeof tbuf, "%dC", d.temp_c[i]);

            rgba_text_bold(rgba, w, h, keys[i], tx[i], ty[i], f.cap(14), f.han(14), l_col, align);
            rgba_text_bold(rgba, w, h, pbuf, tx[i], ty[i] + f.L(31), f.cap(30), f.han(30), p_col, align);
            rgba_text_bold(rgba, w, h, tbuf, tx[i], ty[i] + f.L(56), f.cap(20), f.han(20), t_col, align);
        }
    };

    if (!alert) {
        draw_bc_glass_card(rgba, w, h, f, 26, 122, 344, 326);
        rgba_radial_glow(rgba, w, h, (double)mid_x, (double)f.Y(280), (double)f.L(156), 56, 178, 246, 26);
        rgba_text_bold(rgba, w, h, "胎压与胎温", mid_x, f.Y(150), f.cap(18), f.han(18),
                       kColTagGray, kAlignCenter);
        rgba_fill_rect(rgba, w, h, banner_x + f.L(8), f.Y(166), banner_w - f.L(16), 2, {0, 2, 6, 195});
        rgba_fill_rect(rgba, w, h, banner_x + f.L(8), f.Y(164), banner_w - f.L(16), 2, kColDivider);
        wheel_block(f.Y(202), f.Y(204), f.Y(312));

        bool any_live = false;
        for (int i = 0; i < 4; i++)
            if (corner_severity(d, i) > 0)
                any_live = true;
        if (!any_live)
            rgba_text_bold(rgba, w, h, "行驶后更新", mid_x, f.Y(432), f.cap(17), f.han(17),
                           kColTagGray, kAlignCenter);
        return;
    }

    /* A warning banner over the caption, the chassis lifted to make room for it,
     * and the worst wheel named in the banner. */
    const RgbaCol fill = (worst >= 3) ? RgbaCol{88, 16, 22, 232} : RgbaCol{78, 48, 10, 232};
    const RgbaCol rim = (worst >= 3) ? RgbaCol{239, 68, 68, 245} : RgbaCol{255, 179, 71, 245};
    rgba_radial_glow(rgba, w, h, (double)mid_x, (double)f.Y(242), (double)f.L(176),
                     worst >= 3 ? 239 : 255, worst >= 3 ? 68 : 179, worst >= 3 ? 68 : 71, 44);
    rgba_fill_round_rect(rgba, w, h, banner_x, f.Y(92), banner_w, f.L(40), 8.0 * f.s, fill);
    rgba_stroke_round_rect(rgba, w, h, banner_x, f.Y(92), banner_w, f.L(40), 8.0 * f.s,
                           std::max(1, f.L(2)), rim);

    const char *tag = worst_i == 0 ? "左前" : worst_i == 1 ? "右前" : worst_i == 2 ? "左后" : "右后";
    char line[48] = "!  胎压告警";
    if (d.press_kpa[worst_i] > 0) {
        const int tenths = (d.press_kpa[worst_i] + 5) / 10;
        std::snprintf(line, sizeof line, "!  %s %d.%d bar", tag, tenths / 10, tenths % 10);
    }
    rgba_text_bold(rgba, w, h, line, mid_x, f.Y(120), f.cap(20), f.han(20),
                   (worst >= 3) ? RgbaCol{255, 214, 214, 255} : RgbaCol{255, 240, 199, 255}, kAlignCenter);

    wheel_block(f.Y(154), f.Y(156), f.Y(260));
    rgba_text_bold(rgba, w, h, "按BC键关闭", mid_x, f.Y(398), f.cap(17), f.han(17),
                   kColTagGray, kAlignCenter);
}

struct DecodedCover {
    int rev = 0;
    uint32_t side = 0;
    std::vector<uint8_t> rgba;
    uint8_t glow_r = 56, glow_g = 178, glow_b = 246;
};

const DecodedCover *load_cached_cover(int rev, uint32_t side)
{
    static DecodedCover cache;
    if (rev <= 0 || !side)
        return nullptr;
    if (cache.rev == rev && cache.side == side && cache.rgba.size() == (size_t)side * side * 4)
        return &cache;
    const char *env_path = std::getenv("WOC_BC_COVER");
    const char *path = (env_path && env_path[0]) ? env_path : kBcCoverPath;
    auto fallback_cache = [&]() -> const DecodedCover * {
        return (cache.side == side && cache.rgba.size() == (size_t)side * side * 4) ? &cache : nullptr;
    };
    struct stat st;
    if (stat(path, &st) != 0 || st.st_size <= 0 || st.st_size > 2 * 1024 * 1024) {
        return fallback_cache();
    }
    FILE *f = fopen(path, "rb");
    if (!f)
        return fallback_cache();
    std::vector<uint8_t> raw((size_t)st.st_size);
    const size_t got = fread(raw.data(), 1, raw.size(), f);
    fclose(f);
    if (got != raw.size())
        return fallback_cache();

    int iw = 0, ih = 0, ic = 0;
    stbi_uc *px = stbi_load_from_memory(raw.data(), (int)raw.size(), &iw, &ih, &ic, 4);
    if (!px || iw <= 0 || ih <= 0) {
        if (px) stbi_image_free(px);
        return fallback_cache();
    }

    /* Center-crop to square and bilinearly scale to side x side RGBA. */
    const int crop = std::min(iw, ih);
    const double ox = (double)(iw - crop) * 0.5;
    const double oy = (double)(ih - crop) * 0.5;
    cache.rev = rev;
    cache.side = side;
    cache.rgba.assign((size_t)side * side * 4, 255);
    uint64_t sr = 0, sg = 0, sb = 0, cnt = 0;
    for (uint32_t y = 0; y < side; y++) {
        const double sy = oy + (((double)y + 0.5) * (double)crop / (double)side) - 0.5;
        const int y0 = std::max(0, std::min(ih - 1, (int)std::floor(sy)));
        const int y1 = std::min(ih - 1, y0 + 1);
        const double fy = std::max(0.0, std::min(1.0, sy - (double)y0));
        for (uint32_t x = 0; x < side; x++) {
            const double sx = ox + (((double)x + 0.5) * (double)crop / (double)side) - 0.5;
            const int x0 = std::max(0, std::min(iw - 1, (int)std::floor(sx)));
            const int x1 = std::min(iw - 1, x0 + 1);
            const double fx = std::max(0.0, std::min(1.0, sx - (double)x0));
            const stbi_uc *p00 = px + ((size_t)y0 * iw + x0) * 4;
            const stbi_uc *p10 = px + ((size_t)y0 * iw + x1) * 4;
            const stbi_uc *p01 = px + ((size_t)y1 * iw + x0) * 4;
            const stbi_uc *p11 = px + ((size_t)y1 * iw + x1) * 4;
            uint8_t *dst = &cache.rgba[((size_t)y * side + x) * 4];
            for (int c = 0; c < 4; c++) {
                const double top = (double)p00[c] * (1.0 - fx) + (double)p10[c] * fx;
                const double bot = (double)p01[c] * (1.0 - fx) + (double)p11[c] * fx;
                dst[c] = (uint8_t)std::min(255, std::max(0, (int)(top * (1.0 - fy) + bot * fy + 0.5)));
            }
            if ((x & 3u) == 0 && (y & 3u) == 0 && dst[3] > 128) {
                sr += dst[0];
                sg += dst[1];
                sb += dst[2];
                cnt++;
            }
        }
    }
    stbi_image_free(px);
    if (cnt > 0) {
        cache.glow_r = (uint8_t)(sr / cnt);
        cache.glow_g = (uint8_t)(sg / cnt);
        cache.glow_b = (uint8_t)(sb / cnt);
    } else {
        cache.glow_r = 56; cache.glow_g = 178; cache.glow_b = 246;
    }
    return &cache;
}

void blit_cover_rounded(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h,
                        int ox, int oy, uint32_t side, double radius,
                        const std::vector<uint8_t> &cover)
{
    const double hw = (double)side * 0.5, hh = (double)side * 0.5;
    for (uint32_t y = 0; y < side; y++) {
        const int yy = oy + (int)y;
        if (yy < 0 || yy >= (int)h)
            continue;
        for (uint32_t x = 0; x < side; x++) {
            const int xx = ox + (int)x;
            if (xx < 0 || xx >= (int)w)
                continue;
            const double d = round_box_sdf((double)x + 0.5, (double)y + 0.5, hw, hh, hw, hh, radius);
            if (d >= 0.75)
                continue;
            const double cov = std::min(1.0, std::max(0.0, 0.75 - d));
            const uint8_t *sp = &cover[((size_t)y * side + x) * 4];
            const uint8_t sa = (uint8_t)((double)sp[3] * cov + 0.5);
            blend_px(rgba, w, h, xx, yy, sp[0], sp[1], sp[2], sa);
        }
    }
}

void draw_oem_media_rgba(std::vector<uint8_t> *rgba, uint32_t w, uint32_t h, const BcData &d,
                         int ox, int oy)
{
    /* The reference's media page, its numbers unchanged: the artwork is the
     * wing's own wash (fill_wing_backdrop), the cover sits on it at 176 px with
     * a 4 px corner, then title, artist and the slant rail with the time left
     * -- its four reads at its own rows, so the page looks the same whether or
     * not a cover arrived. */
    const RwFrame f = rw_frame(w, h);
    const int mid_x = f.X(220);
    const int cover_side = std::max(16, f.L(176));
    const int cover_x = f.X(132);
    const int cover_y = f.Y(120);
    const double cover_r = (double)std::max(3, f.L(4));
    const bool has_media = !d.title.empty();
    const DecodedCover *cov = (has_media && d.cover_rev > 0)
                                  ? load_cached_cover(d.cover_rev, (uint32_t)cover_side)
                                  : nullptr;

    /* Cache the static 536x520 wing backdrop + artwork cover per cover_rev so
     * 1 Hz pos_s ticks only memcpy the cached canvas and repaint the text/rail. */
    struct WingBgCache {
        uint32_t w = 0, h = 0;
        int ox = 0, oy = 0, cover_rev = -2, art = -1;
        bool has_media = false;
        std::vector<uint8_t> buf;
    };
    static WingBgCache bg_cache;
    const int art = cov ? 1 : 0;
    const bool cache_hit = bg_cache.w == w && bg_cache.h == h && bg_cache.ox == ox &&
                           bg_cache.oy == oy && bg_cache.cover_rev == d.cover_rev &&
                           bg_cache.art == art && bg_cache.has_media == has_media &&
                           bg_cache.buf.size() == (size_t)w * h * 4;
    if (!cache_hit) {
        bg_cache.w = w; bg_cache.h = h; bg_cache.ox = ox; bg_cache.oy = oy;
        bg_cache.cover_rev = d.cover_rev; bg_cache.art = art; bg_cache.has_media = has_media;
        bg_cache.buf.assign((size_t)w * h * 4, 0);
        fill_wing_backdrop(&bg_cache.buf, w, h, cov ? cov->rgba.data() : nullptr,
                           cov ? cov->side : 0u, ox, oy);
        if (!cov) {
            rgba_radial_glow(&bg_cache.buf, w, h, (double)mid_x, (double)cover_y + cover_side * 0.5,
                             (double)f.L(138), 56, 178, 246, has_media ? 38 : 24);
        }
        if (cov) {
            blit_cover_rounded(&bg_cache.buf, w, h, cover_x, cover_y, (uint32_t)cover_side, cover_r,
                               cov->rgba);
        }
        /* Subtle feathered dark scrim behind title/artist/progress rail so white
         * text stays crisp over bright daytime maps without showing a hard box. */
        if (has_media) {
            const double scx = (double)mid_x;
            const double scy = (double)f.Y(388);
            const double srx = (double)f.L(216);
            const double sry = (double)f.L(88);
            const int x0 = std::max(0, (int)std::floor(scx - srx));
            const int x1 = std::min((int)w - 1, (int)std::ceil(scx + srx));
            const int y0 = std::max(0, (int)std::floor(scy - sry));
            const int y1 = std::min((int)h - 1, (int)std::ceil(scy + sry));
            for (int py = y0; py <= y1; py++) {
                const double ny = ((double)py - scy) / sry;
                for (int px = x0; px <= x1; px++) {
                    const double nx = ((double)px - scx) / srx;
                    const double r2 = nx * nx + ny * ny;
                    if (r2 >= 1.0)
                        continue;
                    const double t = 1.0 - r2;
                    const uint32_t sa = (uint32_t)(t * t * 112.0 + 0.5);
                    if (!sa)
                        continue;
                    uint8_t *p = &bg_cache.buf[((size_t)py * w + (size_t)px) * 4];
                    const uint32_t da = p[3];
                    const uint32_t inv = 255u - sa;
                    const uint32_t oa = sa + (da * inv + 127u) / 255u;
                    if (oa) {
                        p[0] = (uint8_t)((8u * sa + ((uint32_t)p[0] * da * inv) / 255u) / oa);
                        p[1] = (uint8_t)((12u * sa + ((uint32_t)p[1] * da * inv) / 255u) / oa);
                        p[2] = (uint8_t)((20u * sa + ((uint32_t)p[2] * da * inv) / 255u) / oa);
                        p[3] = (uint8_t)std::min<uint32_t>(255u, oa);
                    }
                }
            }
        }
    }
    std::memcpy(rgba->data(), bg_cache.buf.data(), bg_cache.buf.size());

    /* One line per change, so a bare-looking page can be told apart from a
     * page whose source simply ships no artwork. */
    static int seen_rev = -1, seen_art = -1;
    if (d.cover_rev != seen_rev || art != seen_art) {
        seen_rev = d.cover_rev;
        seen_art = art;
        std::fprintf(stderr, "[bc] media: cover_rev=%d artwork=%s\n", d.cover_rev,
                     art ? "yes" : "none");
    }

    if (!cov) {
        /* The empty tile and its double-eighth note, at the reference's offsets. */
        rgba_fill_round_rect(rgba, w, h, cover_x, cover_y, cover_side, cover_side, cover_r, kColTileBg);
        rgba_stroke_round_rect(rgba, w, h, cover_x, cover_y, cover_side, cover_side, cover_r,
                               std::max(1, f.L(2)), kColTileRim);
        const double s = (double)cover_side / 176.0;
        rgba_fill_round_rect(rgba, w, h, mid_x - 29 * s, cover_y + 98 * s, 26 * s, 22 * s, 11 * s,
                             kColIcyBlue);
        rgba_fill_round_rect(rgba, w, h, mid_x + 7 * s, cover_y + 90 * s, 26 * s, 22 * s, 11 * s,
                             kColIcyBlue);
        rgba_fill_rect(rgba, w, h, (int)(mid_x - 8 * s), (int)(cover_y + 52 * s),
                       std::max(2, (int)(5 * s)), std::max(8, (int)(56 * s)), kColIcyBlue);
        rgba_fill_rect(rgba, w, h, (int)(mid_x + 28 * s), (int)(cover_y + 46 * s),
                       std::max(2, (int)(5 * s)), std::max(8, (int)(54 * s)), kColIcyBlue);
        rgba_fill_rect(rgba, w, h, (int)(mid_x - 8 * s), (int)(cover_y + 46 * s),
                       std::max(8, (int)(41 * s)), std::max(3, (int)(8 * s)), kColIcyBlue);
    }

    if (!has_media) {
        rgba_text_bold(rgba, w, h, "暂无媒体播放", mid_x, f.Y(338), f.cap(30), f.han(30),
                       kColMediaSub, kAlignCenter);
        rgba_text_bold(rgba, w, h, "按BC键切换", mid_x, f.Y(376), f.cap(21), f.han(21),
                       kColTagGray, kAlignCenter);
        return;
    }

    const int title_room = f.L(392);
    uint32_t t_cap = f.cap(32), t_han = f.han(32);
    while (t_cap > 10 && (int)overlay_run_width_scaled(d.title.c_str(), t_cap, t_han) > title_room) {
        t_cap--;
        t_han--;
    }
    const std::string t_line = overlay_clip_run_scaled(d.title, t_cap, t_han, (uint32_t)title_room);
    rgba_text_bold(rgba, w, h, t_line, mid_x, f.Y(338), t_cap, t_han, kColWhite, kAlignCenter);

    if (!d.artist.empty()) {
        const int artist_room = f.L(388);
        uint32_t a_cap = f.cap(25), a_han = f.han(25);
        while (a_cap > 9 &&
               (int)overlay_run_width_scaled(d.artist.c_str(), a_cap, a_han) > artist_room) {
            a_cap--;
            a_han--;
        }
        const std::string a_line =
            overlay_clip_run_scaled(d.artist, a_cap, a_han, (uint32_t)artist_room);
        rgba_text_bold(rgba, w, h, a_line, mid_x, f.Y(382), a_cap, a_han, kColMediaSub, kAlignCenter);
    }

    const int bar_w = f.L(356);
    const int bar_x0 = mid_x - bar_w / 2;
    const int bar_x1 = bar_x0 + bar_w;
    const int bar_y = f.Y(440);
    const int bar_h = std::max(6, f.L(12));

    if (d.dur_s > 0 && d.pos_s >= 0) {
        const int rem = std::max(0, d.dur_s - d.pos_s);
        char rem_buf[40];
        if (!d.playing)
            std::snprintf(rem_buf, sizeof rem_buf, "已暂停  -%d:%02d", rem / 60, rem % 60);
        else
            std::snprintf(rem_buf, sizeof rem_buf, "-%d:%02d", rem / 60, rem % 60);
        rgba_text_bold(rgba, w, h, rem_buf, bar_x1, f.Y(426), f.cap(22), f.han(22),
                       d.playing ? kColMediaTme : kColAmber, kAlignRight);

        const double frac = std::min(1.0, std::max(0.0, (double)d.pos_s / (double)d.dur_s));
        const int fill_w = std::max(bar_h + 2, (int)(frac * (double)bar_w + 0.5));
        rgba_slant_bar(rgba, w, h, bar_x0, bar_y, bar_w, bar_h, bar_w, kColProgTrk);
        rgba_slant_bar(rgba, w, h, bar_x0, bar_y, bar_w, bar_h, fill_w,
                       d.playing ? kColMediaCy : kColAmber);
    } else {
        rgba_text_bold(rgba, w, h, d.playing ? "直播音频" : "已暂停", bar_x1, f.Y(428),
                       f.cap(20), f.han(20), d.playing ? kColMediaCy : kColAmber, kAlignRight);
    }
}

}  // namespace

const char *bc_page_name(int page)
{
    switch (page) {
    case kBcTrip: return "trip";
    case kBcTpms: return "tpms";
    case kBcMedia: return "media";
    case kBcEnergy: return "energy";
    default: return "off";
    }
}

int bc_page_parse(const std::string &name)
{
    if (name == "trip" || name == "1") return kBcTrip;
    if (name == "tpms" || name == "2") return kBcTpms;
    if (name == "media" || name == "3") return kBcMedia;
    if (name == "energy" || name == "4") return kBcEnergy;
    return kBcOff;
}

bool BcData::same(const BcData &o) const
{
    if (page != o.page || trip_km_x10 != o.trip_km_x10 || drive_min != o.drive_min ||
        fuel_x10 != o.fuel_x10 || inst_fuel_x10 != o.inst_fuel_x10 ||
        elec_x10 != o.elec_x10 || inst_elec_x10 != o.inst_elec_x10 || range_km != o.range_km ||
        ev_range_km != o.ev_range_km || hv_soc != o.hv_soc || batt_c != o.batt_c ||
        drive_pct != o.drive_pct || recup_pct != o.recup_pct || oil_c != o.oil_c ||
        coolant_c != o.coolant_c || soc12 != o.soc12 || title != o.title ||
        artist != o.artist || playing != o.playing || pos_s != o.pos_s ||
        dur_s != o.dur_s || cover_rev != o.cover_rev)
        return false;
    for (int i = 0; i < 4; i++) {
        if (press_kpa[i] != o.press_kpa[i] || target_kpa[i] != o.target_kpa[i] ||
            temp_c[i] != o.temp_c[i] || warn[i] != o.warn[i])
            return false;
    }
    return true;
}

BcStore &BcStore::instance()
{
    static BcStore s;
    return s;
}

void BcStore::set(const BcData &d)
{
    std::lock_guard<std::mutex> lock(mu_);
    d_ = d;
}

BcData BcStore::get() const
{
    std::lock_guard<std::mutex> lock(mu_);
    return d_;
}

bool bc_read_shared(BcData *out)
{
    if (!out)
        return false;
    struct stat st;
    if (stat(kBcSharedPath, &st) != 0)
        return false;
    FILE *f = fopen(kBcSharedPath, "r");
    if (!f)
        return false;
    BcData d;
    char line[320];
    while (fgets(line, sizeof(line), f)) {
        char *eq = std::strchr(line, '=');
        if (!eq)
            continue;
        *eq = 0;
        const char *key = line;
        char *val = eq + 1;
        size_t len = std::strlen(val);
        while (len && (val[len - 1] == '\n' || val[len - 1] == '\r' || val[len - 1] == ' '))
            val[--len] = 0;
        if (!std::strcmp(key, "page")) d.page = bc_page_parse(val);
        else if (!std::strcmp(key, "trip_km_x10")) d.trip_km_x10 = std::atoi(val);
        else if (!std::strcmp(key, "drive_min")) d.drive_min = std::atoi(val);
        else if (!std::strcmp(key, "fuel_x10")) d.fuel_x10 = std::atoi(val);
        else if (!std::strcmp(key, "inst_fuel_x10")) d.inst_fuel_x10 = std::atoi(val);
        else if (!std::strcmp(key, "elec_x10")) d.elec_x10 = std::atoi(val);
        else if (!std::strcmp(key, "inst_elec_x10")) d.inst_elec_x10 = std::atoi(val);
        else if (!std::strcmp(key, "range_km")) d.range_km = std::atoi(val);
        else if (!std::strcmp(key, "ev_range_km")) d.ev_range_km = std::atoi(val);
        else if (!std::strcmp(key, "hv_soc")) d.hv_soc = std::atoi(val);
        else if (!std::strcmp(key, "batt_c")) d.batt_c = std::atoi(val);
        else if (!std::strcmp(key, "drive_pct")) d.drive_pct = std::atoi(val);
        else if (!std::strcmp(key, "recup_pct")) d.recup_pct = std::atoi(val);
        else if (!std::strcmp(key, "oil_c")) d.oil_c = std::atoi(val);
        else if (!std::strcmp(key, "coolant_c")) d.coolant_c = std::atoi(val);
        else if (!std::strcmp(key, "soc12")) d.soc12 = std::atoi(val);
        else if (!std::strcmp(key, "playing")) d.playing = (std::atoi(val) != 0);
        else if (!std::strcmp(key, "pos_s")) d.pos_s = std::atoi(val);
        else if (!std::strcmp(key, "dur_s")) d.dur_s = std::atoi(val);
        else if (!std::strcmp(key, "cover_rev")) d.cover_rev = std::atoi(val);
        else if (!std::strcmp(key, "bsm_left")) d.bsm_left = std::atoi(val);
        else if (!std::strcmp(key, "bsm_right")) d.bsm_right = std::atoi(val);
        else if (!std::strcmp(key, "turn_sig")) d.turn_sig = std::atoi(val);
        else if (!std::strcmp(key, "title")) d.title.assign(val);
        else if (!std::strcmp(key, "artist")) d.artist.assign(val);
        else if (!std::strncmp(key, "tpms_p", 6) && key[6] >= '0' && key[6] <= '3')
            d.press_kpa[key[6] - '0'] = std::atoi(val);
        else if (!std::strncmp(key, "tpms_target", 11) && key[11] >= '0' && key[11] <= '3')
            d.target_kpa[key[11] - '0'] = std::atoi(val);
        else if (!std::strncmp(key, "tpms_t", 6) && key[6] >= '0' && key[6] <= '3')
            d.temp_c[key[6] - '0'] = std::atoi(val);
        else if (!std::strncmp(key, "tpms_w", 6) && key[6] >= '0' && key[6] <= '3')
            d.warn[key[6] - '0'] = (std::atoi(val) != 0);
    }
    fclose(f);
    *out = d;
    return true;
}

bool bc_spec_valid(const BcOverlaySpec &spec)
{
    SpeedOverlaySpec s;
    s.w = spec.w;
    s.h = spec.h;
    s.blur = spec.blur;
    s.feather = spec.feather;
    s.alpha = spec.alpha;
    s.liquid = spec.liquid;
    s.plate = spec.plate;
    return speed_spec_valid(s);
}

bool bc_overlay_draw(const uint8_t *src, uint32_t src_w, uint32_t src_h,
                     const SpeedSourceWindow &win, const BcOverlaySpec &spec,
                     std::vector<uint8_t> *atlas, std::vector<uint8_t> *alpha)
{
    if (!atlas || !bc_spec_valid(spec) || spec.data.page == kBcOff)
        return false;
    const size_t n = (size_t)spec.w * spec.h;
    std::vector<uint8_t> fg(n, 0);
    std::vector<uint8_t> fg_u(n, 128);
    std::vector<uint8_t> fg_v(n, 128);
    switch (spec.data.page) {
    case kBcTrip:
        draw_trip_page(&fg, &fg_u, &fg_v, spec.w, spec.h, spec.data);
        break;
    case kBcTpms:
        draw_tpms_page(&fg, &fg_u, &fg_v, spec.w, spec.h, spec.data);
        break;
    case kBcMedia:
        draw_media_page(&fg, &fg_u, &fg_v, spec.w, spec.h, spec.data);
        break;
    case kBcEnergy:
        draw_trip_page(&fg, &fg_u, &fg_v, spec.w, spec.h, spec.data);
        break;
    default:
        return false;
    }
    SpeedOverlaySpec shape;
    shape.w = spec.w;
    shape.h = spec.h;
    shape.blur = spec.blur;
    shape.feather = spec.feather;
    shape.alpha = spec.alpha;
    shape.liquid = spec.liquid;
    shape.plate = spec.plate;
    shape.unit = false;
    shape.kmh = -1;
    return overlay_draw_glass_masked(src, src_w, src_h, win, shape, fg, &fg_u, &fg_v, atlas, alpha);
}

bool bc_overlay_draw_rgba(const BcOverlaySpec &spec, std::vector<uint8_t> *rgba)
{
    if (!rgba || !bc_spec_valid(spec) || spec.data.page == kBcOff)
        return false;
    rgba->assign((size_t)spec.w * spec.h * 4, 0);
    /* No plate. The reference draws its right widget straight onto the gauge
     * face: the only background it has is the wing-shaped artwork wash on the
     * media page, and the trip / TPMS pages are bare text over the dial. The
     * rounded glass card that used to be filled in here was ours, and it is
     * exactly what made the three pages read as a card stuck on the dial
     * rather than part of the wing. */
    switch (spec.data.page) {
    case kBcTrip:
        draw_oem_trip_rgba(rgba, spec.w, spec.h, spec.data);
        return true;
    case kBcTpms:
        draw_oem_tpms_rgba(rgba, spec.w, spec.h, spec.data);
        return true;
    case kBcMedia:
        /* The wash is clipped by the wing contour in panel pixels, so a spec
         * without the layer's origin silently paints nothing. Say so once. */
        if (spec.ox == 0 && spec.oy == 0) {
            static bool warned = false;
            if (!warned) {
                warned = true;
                std::fprintf(stderr, "[bc] media page drawn at panel 0,0: no wing to clip the "
                                     "artwork wash to, the page will come up bare\n");
            }
        }
        draw_oem_media_rgba(rgba, spec.w, spec.h, spec.data, spec.ox, spec.oy);
        return true;
    case kBcEnergy:
        draw_oem_energy_rgba(rgba, spec.w, spec.h, spec.data);
        return true;
    default:
        rgba->clear();
        return false;
    }
}

}  // namespace woc
