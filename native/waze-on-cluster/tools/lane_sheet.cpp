// SPDX-License-Identifier: GPL-3.0-or-later
// Render lane guidance rows at the three real card sizes side by side, so the
// arrow geometry can be judged without a car: the shapes, the stroke weight
// and the spacing all have to survive at 228x84 (HUD) as well as 360x116.
//
//   build\host\lane_sheet.exe build\host\lane_sheet.pgm
#include "speed_overlay.h"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

int main(int argc, char **argv)
{
    const char *out = argc > 1 ? argv[1] : "lane_sheet.pgm";
    struct Card { uint32_t w, h; };
    const Card sizes[] = {{416, 132}, {360, 116}, {264, 116}};
    const char *lanes[] = {
        "L:0,L:0,S:1,S:1,r:1,R:0,R:0",
        "S/,R/S,/L",
        "L:0,l:0,S:1,r:1,R:0,U:0",
        "S:1",
    };
    const uint32_t rows = sizeof(lanes) / sizeof(lanes[0]);
    const uint32_t cols = sizeof(sizes) / sizeof(sizes[0]);
    const uint32_t pad = 8;

    uint32_t W = pad, H = pad;
    for (uint32_t c = 0; c < cols; c++) W += sizes[c].w + pad;
    for (uint32_t r = 0; r < rows; r++) H += sizes[0].h + pad;

    std::vector<uint8_t> sheet((size_t)W * H, 18);

    for (uint32_t r = 0; r < rows; r++) {
        uint32_t x = pad, y = pad + r * (sizes[0].h + pad);
        for (uint32_t c = 0; c < cols; c++) {
            woc::GuidanceOverlaySpec spec;
            spec.w = sizes[c].w;
            spec.h = sizes[c].h;
            spec.kind = woc::kCardTurn;
            spec.oem_box = 1;
            spec.data.nav_active = 1;
            spec.data.turn = woc::kTurnRight;
            spec.data.next_turn = woc::kTurnLeft;
            spec.data.distance_m = 300;
            spec.data.road = "\xe8\xbf\x9b\xe5\x85\xa5 \xe9\xbe\x99\xe4\xba\x95\xe8\xb7\xaf";
            spec.data.lanes = lanes[r];
            spec.plate = sizes[c].h >= 116;
            std::vector<uint8_t> fg;
            woc::guidance_overlay_content(spec, &fg);
            for (uint32_t iy = 0; iy < sizes[c].h; iy++)
                for (uint32_t ix = 0; ix < sizes[c].w; ix++) {
                    const uint8_t v = fg[(size_t)iy * sizes[c].w + ix];
                    if (v) sheet[(size_t)(y + iy) * W + x + ix] = v;
                }
            x += sizes[c].w + pad;
        }
    }

    FILE *f = fopen(out, "wb");
    if (!f) { fprintf(stderr, "cannot write %s\n", out); return 1; }
    fprintf(f, "P5\n%u %u\n255\n", W, H);
    fwrite(sheet.data(), 1, sheet.size(), f);
    fclose(f);
    printf("wrote %s (%ux%u)\n", out, W, H);
    return 0;
}
