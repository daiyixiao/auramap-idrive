// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 FullView contributors
/* OEM BC (on-board computer) right-dial liquid-glass overlay card.
 *
 * Fullscreen mode only: sits inside the right gauge ring (default 372x248 at
 * 1284,240 on 1920x720) and cycles Trip -> TPMS -> Media -> Off on short presses
 * of the steering column BC stalk button (0x40). Data arrives from bc_feed.js
 * via /dev/shm/waze-on-cluster-bc or {"cmd":"bc",...} on the control socket. */
#ifndef WOC_BC_OVERLAY_H
#define WOC_BC_OVERLAY_H

#include <stdint.h>

#include <mutex>
#include <string>
#include <vector>

#include "speed_overlay.h"

namespace woc {

enum BcPage {
    kBcOff = 0,
    kBcTrip = 1,
    kBcTpms = 2,
    kBcMedia = 3,
    kBcEnergy = 4
};

const char *bc_page_name(int page);
int bc_page_parse(const std::string &name);

struct BcData {
    int page = kBcOff;

    /* Trip / Range */
    int trip_km_x10 = -1;
    int drive_min = -1;
    int fuel_x10 = -1;     /* L/100km * 10 */
    int inst_fuel_x10 = -1;/* instantaneous L/100km * 10 */
    int elec_x10 = -1;     /* kWh/100km * 10 */
    int inst_elec_x10 = -1;/* instantaneous kWh/100km * 10 */
    int range_km = -1;     /* tank or total range */
    int ev_range_km = -1;  /* PHEV/EV electric range */

    /* Energy / Powertrain */
    int hv_soc = -1;       /* HV battery SOC 0..100 % */
    int batt_c = -999;     /* HV battery temp C */
    int drive_pct = -1;    /* eDRIVE power 0..100 % */
    int recup_pct = -1;    /* CHARGE regen 0..100 % */
    int oil_c = -999;      /* Engine oil temp C */
    int coolant_c = -999;  /* Coolant temp C */
    int soc12 = -1;        /* 12V aux battery SOC 0..100 % */

    /* TPMS: 0=FL, 1=FR, 2=RL, 3=RR */
    int press_kpa[4] = {-1, -1, -1, -1};
    int target_kpa[4] = {-1, -1, -1, -1};
    int temp_c[4] = {-999, -999, -999, -999};
    bool warn[4] = {false, false, false, false};

    /* Media */
    std::string title;
    std::string artist;
    bool playing = false;
    int pos_s = -1;
    int dur_s = -1;
    int cover_rev = 0;

    /* Exterior mirror blind-spot / LCW warning: 0=off, 1=steady, 2=acute */
    int bsm_left = 0;
    int bsm_right = 0;

    /* Logical turn signal from de.bmw.body.Light: 0=off, 1=left, 2=right */
    int turn_sig = 0;

    bool same(const BcData &o) const;
};

const char *const kBcSharedPath = "/dev/shm/waze-on-cluster-bc";
const char *const kBcCoverPath = "/dev/shm/waze-on-cluster-bc-cover";

bool bc_read_shared(BcData *out);

class BcStore {
public:
    static BcStore &instance();

    void set(const BcData &d);
    BcData get() const;

private:
    BcStore() = default;
    mutable std::mutex mu_;
    BcData d_;
};

struct BcOverlaySpec {
    uint32_t w = 0, h = 0;
    /* Where this layer sits on the panel. The media page's artwork wash is
     * clipped by the wing's contour in panel pixels, so it needs the origin. */
    int32_t ox = 0, oy = 0;
    uint32_t blur = 20;
    uint32_t feather = 14;
    uint8_t alpha = 214;
    bool liquid = true;
    bool plate = true;
    BcData data;
};

bool bc_spec_valid(const BcOverlaySpec &spec);

/* Renders the active BC page onto liquid glass (or returns false when page == kBcOff). */
bool bc_overlay_draw(const uint8_t *src, uint32_t src_w, uint32_t src_h,
                     const SpeedSourceWindow &win, const BcOverlaySpec &spec,
                     std::vector<uint8_t> *atlas, std::vector<uint8_t> *alpha);

/* Renders the active BC page directly into an atomic RGBA8888 buffer (BMW iDrive 7 OEM style). */
bool bc_overlay_draw_rgba(const BcOverlaySpec &spec, std::vector<uint8_t> *rgba);

}  // namespace woc

#endif
