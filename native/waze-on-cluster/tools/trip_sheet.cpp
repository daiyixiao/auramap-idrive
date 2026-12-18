// SPDX-License-Identifier: GPL-3.0-or-later
// Render the arrival (trip) strip at the sizes the profiles actually ask for,
// and report the ink's vertical extents so the strip can be centred by
// measurement instead of by assumption.
//
//   build\host\trip_sheet.exe build\host\trip_sheet.pgm
#include "speed_overlay.h"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

int main(int argc, char **argv)
{
    const char *out = argc > 1 ? argv[1] : "trip_sheet.pgm";
    struct Case { const char *name; uint32_t w, h, cap; };
    const Case cases[] = {
        {"hud 280x44 cap20", 280, 44, 20},
        {"hud 264x44 cap20", 264, 44, 20},
        {"panel 480x68", 480, 68, 0},
        {"panel 480x72", 480, 72, 0},
        {"hud 280x44 cap18", 280, 44, 18},
        {"hud 272x44 cap20", 272, 44, 20},
    };
    const size_t n = sizeof(cases) / sizeof(cases[0]);
    const uint32_t pad = 8;

    uint32_t W = 0, H = pad;
    for (size_t i = 0; i < n; i++) {
        if (cases[i].w + pad * 2 > W)
            W = cases[i].w + pad * 2;
        H += cases[i].h + pad;
    }
    std::vector<uint8_t> sheet((size_t)W * H, 26);

    uint32_t y0 = pad;
    for (size_t i = 0; i < n; i++) {
        woc::GuidanceOverlaySpec spec;
        spec.w = cases[i].w;
        spec.h = cases[i].h;
        spec.cap = cases[i].cap;
        spec.kind = woc::kCardTrip;
        spec.data.nav_active = 1;
        spec.data.remain_m = 11400;
        spec.data.arrival_hh = 18;
        spec.data.arrival_mm = 42;
        spec.data.eta_min = 18;
        std::vector<uint8_t> fg;
        woc::guidance_overlay_content(spec, &fg);

        uint32_t top = cases[i].h, bot = 0;
        bool any = false;
        for (uint32_t r = 0; r < cases[i].h; r++) {
            bool row = false;
            for (uint32_t c = 0; c < cases[i].w; c++)
                if (fg[(size_t)r * cases[i].w + c])
                    row = true;
            if (row) {
                if (!any)
                    top = r;
                any = true;
                bot = r;
            }
            for (uint32_t c = 0; c < cases[i].w; c++) {
                const uint8_t v = fg[(size_t)r * cases[i].w + c];
                if (v)
                    sheet[(size_t)(y0 + r) * W + pad + c] = v;
            }
        }
        uint32_t xl = cases[i].w, xr = 0;
        for (uint32_t c = 0; c < cases[i].w; c++) {
            bool col = false;
            for (uint32_t r = 0; r < cases[i].h; r++)
                if (fg[(size_t)r * cases[i].w + c])
                    col = true;
            if (col) {
                if (xl == cases[i].w)
                    xl = c;
                xr = c;
            }
        }
        if (any && cases[i].w == 280)
            for (uint32_t r = 0; r < cases[i].h; r++) {
                uint32_t cnt = 0;
                for (uint32_t c = 0; c < cases[i].w; c++)
                    cnt += fg[(size_t)r * cases[i].w + c] ? 1 : 0;
                fprintf(stderr, "row %2u |%s %u\n", r, std::string(cnt / 4, '#').c_str(), cnt);
            }
        if (any)
            fprintf(stderr, "%-18s rows %2u..%2u (top %2u bottom %2u)  cols %3u..%3u (left %3u right %3u)\n",
                    cases[i].name, top, bot, top, cases[i].h - 1 - bot, xl, xr, xl, cases[i].w - 1 - xr);
        else
            fprintf(stderr, "%-18s EMPTY\n", cases[i].name);
        y0 += cases[i].h + pad;
    }

    FILE *f = fopen(out, "wb");
    if (!f) { fprintf(stderr, "cannot write %s\n", out); return 1; }
    fprintf(f, "P5\n%u %u\n255\n", W, H);
    fwrite(sheet.data(), 1, sheet.size(), f);
    fclose(f);
    printf("wrote %s (%ux%u)\n", out, W, H);
    return 0;
}
