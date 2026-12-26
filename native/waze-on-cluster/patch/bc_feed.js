// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 FullView contributors
/* Read-only SOME/IP reader for the right-dial OEM BC (on-board computer) card.
 *
 * Subscribes (zero setters, zero UDS) to:
 *   - de.bmw.body.Light (instance '1'): IndicatorSteeringColumn /
 *     IndicatorSteeringColumnComplete, bitmask 0x40 on operationColumnStalks
 *     (short press <= 1200ms cycles trip -> tpms -> media -> off -> trip;
 *     long press > 1200ms is ignored to preserve factory trip reset).
 *   - de.bmw.infotainment.KombiIF: travel distance, duration, avg fuel/elec,
 *     tank & EV range.
 *   - de.bmw.infotainment.vehicle.TPMS: tyre pressures, targets, temperatures.
 *   - de.bmw.infotainment.hmi.hmimediastate.HmiMediaState ('HMI_CID') &
 *     de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer ('CarPlayMedia').
 *
 * Node 8.16.2 on the unit (ES5 only). No external dependencies. */
'use strict';

var fs = require('fs');
var net = require('net');
var path = require('path');

var IFACES = '/etc/oap/someip/someip-interfaces.json';
var OUT_PATH = process.env.WOC_BC_OUT || '/dev/shm/waze-on-cluster-bc';
var COVER_PATH = process.env.WOC_BC_COVER || '/dev/shm/waze-on-cluster-bc-cover';
var STATE_PATH = process.env.WOC_BC_STATE || '/var/opt/waze-on-cluster/bc.state';
var MAX_COVER_BYTES = 2 * 1024 * 1024;
var LIGHT_SVC = 'de.bmw.body.Light';
var KOMBI_SVC = 'de.bmw.infotainment.KombiIF';
var TPMS_SVC = 'de.bmw.infotainment.vehicle.TPMS';
var HMI_MEDIA_SVC = 'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState';
var MEDIA_PLAYER_SVC = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
var EFF_SVC = 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2';
var CDS_SVC = 'de.bmw.infotainment.vehicle.CDS';
var CDS2_SVC = 'de.bmw.infotainment.vehicle.CDS2';
var VEH2_SVC = 'de.bmw.infotainment.vehicle.Vehicle2';
var FES_SVC = 'de.bmw.infotainment.drivingexcitement.FES';
var CLIMATE2_SVC = 'de.bmw.infotainment.climate.Climate2';
var LCA_SVC = 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance';
var ADV_LCA_SVC = 'de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance';
var DAA_SVC = 'de.bmw.environmentalmodel.DAADataServer';
var SICHT_SVC = 'de.bmw.infotainment.navigation.sichtabsicht.SichtAbsicht';
var MDRIVE_SVC = 'de.bmw.infotainment.misc.MDrive';
var PATCH_SOCK = process.env.WOC_PATCH_SOCK || '/dev/shm/waze-on-cluster/patch.sock';
var CAM_SVC = 'de.bmw.infotainment.video.cameraproxy.CameraProxy';
var ICAM2_SVC = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
var CAM34_SOCK = '/run/bimmerhub-cam34/ctl.sock';
var CAMWAKE_STATUS = '/dev/shm/waze-on-cluster-camwake';

var BC_BIT = 0x40;
var SHORT_PRESS_MAX_MS = 1200;
var THROTTLE_MS = 80;
var CALL_MS = 1500;
var POLL_MS = 6000;
var MEDIA_HOLD_MS = 5000;
var PAGES = ['trip', 'tpms', 'media', 'energy'];

function finiteNum(x) {
    return typeof x === 'number' && isFinite(x);
}

function cleanText(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/[\r\n\0]/g, ' ').replace(/\s+/g, ' ').trim();
}

function nextPage(cur) {
    var idx = PAGES.indexOf(cur);
    return PAGES[(idx < 0 ? 0 : idx + 1) % PAGES.length];
}

function createStateMachine(initialPage, onEmit) {
    var state = {
        page: PAGES.indexOf(initialPage) >= 0 ? initialPage : 'trip',
        trip_km_x10: -1,
        drive_min: -1,
        fuel_x10: -1,
        inst_fuel_x10: -1,
        elec_x10: -1,
        inst_elec_x10: -1,
        range_km: -1,
        ev_range_km: -1,
        hv_soc: -1,
        batt_c: -999,
        drive_pct: -1,
        recup_pct: -1,
        oil_c: -999,
        coolant_c: -999,
        soc12: -1,
        tpms_p: [-1, -1, -1, -1],
        tpms_target: [-1, -1, -1, -1],
        tpms_t: [-999, -999, -999, -999],
        tpms_w: [0, 0, 0, 0],
        playing: 0,
        title: '',
        artist: '',
        pos_s: -1,
        dur_s: -1,
        cover_rev: 0,
        bsm_left: 0,
        bsm_right: 0,
        turn_sig: 0
    };
    var pressedAt = 0;
    var lastEmitAt = 0;
    var lastMediaAt = 0;
    var timer = null;
    var dirty = false;

    function snapshot() {
        return {
            page: state.page,
            trip_km_x10: state.trip_km_x10,
            drive_min: state.drive_min,
            fuel_x10: state.fuel_x10,
            inst_fuel_x10: state.inst_fuel_x10,
            elec_x10: state.elec_x10,
            inst_elec_x10: state.inst_elec_x10,
            range_km: state.range_km,
            ev_range_km: state.ev_range_km,
            hv_soc: state.hv_soc,
            batt_c: state.batt_c,
            drive_pct: state.drive_pct,
            recup_pct: state.recup_pct,
            oil_c: state.oil_c,
            coolant_c: state.coolant_c,
            soc12: state.soc12,
            tpms_p: state.tpms_p.slice(),
            tpms_target: state.tpms_target.slice(),
            tpms_t: state.tpms_t.slice(),
            tpms_w: state.tpms_w.slice(),
            playing: state.playing,
            title: state.title,
            artist: state.artist,
            pos_s: state.pos_s,
            dur_s: state.dur_s,
            cover_rev: state.cover_rev,
            bsm_left: state.bsm_left,
            bsm_right: state.bsm_right,
            turn_sig: state.turn_sig
        };
    }

    function emitNow(nowMs, reason) {
        if (timer) { clearTimeout(timer); timer = null; }
        dirty = false;
        lastEmitAt = nowMs;
        if (onEmit) onEmit(snapshot(), reason);
    }

    function scheduleEmit(nowMs) {
        dirty = true;
        var elapsed = lastEmitAt ? (nowMs - lastEmitAt) : THROTTLE_MS;
        if (elapsed >= THROTTLE_MS) {
            emitNow(nowMs, 'data');
        } else if (!timer) {
            timer = setTimeout(function () {
                timer = null;
                if (dirty) emitNow(Date.now(), 'throttle');
            }, THROTTLE_MS - elapsed);
        }
    }

    function onStalk(val, nowMs) {
        if (!val || typeof val !== 'object') return false;
        var mask = finiteNum(val.operationColumnStalks) ? val.operationColumnStalks : 0;
        var down = (mask & BC_BIT) !== 0;
        if (down && !pressedAt) {
            pressedAt = nowMs;
            return false;
        }
        if (!down && pressedAt) {
            var dt = nowMs - pressedAt;
            pressedAt = 0;
            if (dt >= 0 && dt <= SHORT_PRESS_MAX_MS) {
                state.page = nextPage(state.page);
                emitNow(nowMs, 'page');
                return true;
            }
        }
        return false;
    }

    function updateData(patch, nowMs) {
        if (!patch || typeof patch !== 'object') return false;
        var t = nowMs || Date.now();
        if (typeof patch.title === 'string' && patch.title.length > 0) {
            lastMediaAt = t;
        } else if (patch.title === '' && state.title && (t - lastMediaAt) < MEDIA_HOLD_MS) {
            delete patch.title;
            if (patch.artist === '') delete patch.artist;
            if (patch.playing === 0) delete patch.playing;
        }
        var changed = false;
        Object.keys(patch).forEach(function (k) {
            var v = patch[k];
            if (Array.isArray(v) && Array.isArray(state[k])) {
                for (var i = 0; i < v.length && i < state[k].length; i++) {
                    if (v[i] !== undefined && v[i] !== state[k][i]) {
                        state[k][i] = v[i];
                        changed = true;
                    }
                }
            } else if (v !== undefined && v !== state[k]) {
                state[k] = v;
                changed = true;
            }
        });
        if (changed) scheduleEmit(nowMs);
        return changed;
    }

    return {
        state: snapshot,
        onStalk: onStalk,
        updateData: updateData,
        emitNow: emitNow,
        dispose: function () { if (timer) { clearTimeout(timer); timer = null; } }
    };
}

function computeFesEnergy(opts) {
    var speed = finiteNum(opts.speedKmh) ? opts.speedKmh : 0;
    var rpm = finiteNum(opts.rpm) ? opts.rpm : 0;
    var trqNm = finiteNum(opts.trqNm) ? opts.trqNm : 0;
    var pwrKw = finiteNum(opts.pwrKw) ? opts.pwrKw : 0;
    var crankNm = finiteNum(opts.crankNm) ? opts.crankNm : 0;
    var effMode = finiteNum(opts.effMode) ? opts.effMode : 0;
    var acCompRaw = finiteNum(opts.acCompRaw) ? opts.acCompRaw : -1;
    var kombiAcRep = finiteNum(opts.kombiAcRep) ? opts.kombiAcRep : 0;

    var mechKw = pwrKw > 0 ? pwrKw : ((trqNm > 0 && rpm > 0) ? (trqNm * rpm / 9550.0) : 0);
    /* Calibrated to live 110 km/h anchor: OEM 22.0 vs uncalibrated 34.7 kWh/100km. */
    var driveKw = mechKw > 0 ? (mechKw * 0.74) : 0;
    var acKw = acCompRaw >= 0
        ? (acCompRaw > 0 ? (acCompRaw / 254.0) * 3.5 : 0)
        : (kombiAcRep > 0 ? Math.min(4.0, kombiAcRep * 0.4) : 0);
    var auxKw = 0.4; /* baseline 12V DCDC, pumps, lighting & infotainment */
    var totalKw = driveKw + acKw + auxKw;
    if (speed < 0.5 && rpm < 10) {
        return { inst_elec_x10: 0, drive_pct: 0, recup_pct: 0 };
    }
    if (driveKw > 0.05 && speed >= 0.5) {
        var kwh100 = Math.min(60.0, Math.max(0.0, (totalKw / speed) * 100.0));
        return {
            inst_elec_x10: Math.round(kwh100 * 10),
            drive_pct: Math.max(1, Math.min(100, Math.round((totalKw / 150.0) * 100.0))),
            recup_pct: 0
        };
    }
    if (effMode === 264 || (rpm >= 10 && trqNm === 0 && Math.abs(crankNm) > 2.5)) {
        return {
            inst_elec_x10: 0,
            drive_pct: 0,
            recup_pct: Math.max(1, Math.min(100, Math.round(Math.abs(crankNm) * 0.8)))
        };
    }
    if (speed >= 0.5) {
        var coastKwh100 = Math.min(60.0, Math.max(0.0, (totalKw / speed) * 100.0));
        return {
            inst_elec_x10: Math.round(coastKwh100 * 10),
            drive_pct: Math.max(1, Math.min(100, Math.round((totalKw / 150.0) * 100.0))),
            recup_pct: 0
        };
    }
    return { inst_elec_x10: 0, drive_pct: 0, recup_pct: 0 };
}

function normalizePressKpa(v) {
    if (!finiteNum(v) || v < 0 || v >= 65530) return -1;
    /* BMW signals may report kPa (180..450), bar (1.8..4.5), or 0.1 bar (18..45) */
    if (v > 0 && v < 10) return Math.round(v * 100);
    if (v >= 10 && v <= 60) return Math.round(v * 10);
    if (v >= 80 && v <= 900) return Math.round(v);
    return -1;
}

function normalizeTempC(v) {
    if (!finiteNum(v) || v <= -100 || v >= 250) return -999;
    return Math.round(v);
}

function parseKombi(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'statusBordcomputerTravelData') {
        var dist = finiteNum(v.wayPassed) && v.wayPassed < 65535 ? v.wayPassed
                 : finiteNum(v.distance) ? v.distance
                 : finiteNum(v.travelDistance) ? v.travelDistance : null;
        if (dist !== null && dist >= 0 && dist < 1000000)
            patch.trip_km_x10 = Math.round(dist * 10);
        var mins = null;
        if (finiteNum(v.rideDurationHours) && finiteNum(v.rideDurationMinutes) &&
            v.rideDurationHours < 4095 && v.rideDurationMinutes < 255) {
            mins = v.rideDurationHours * 60 + v.rideDurationMinutes;
        } else if (finiteNum(v.drivingTimeMinutes)) {
            mins = v.drivingTimeMinutes;
        } else if (finiteNum(v.durationMinutes)) {
            mins = v.durationMinutes;
        } else if (finiteNum(v.drivingTime)) {
            mins = v.drivingTime;
        }
        if (mins !== null && mins >= 0 && mins < 100000)
            patch.drive_min = Math.round(mins);
    } else if (field === 'statusBordcomputerAverage') {
        var fAvg = finiteNum(v.consumptionAverage1BC1) ? v.consumptionAverage1BC1
                 : finiteNum(v.consumptionAverage2BC1) ? v.consumptionAverage2BC1
                 : finiteNum(v.consumptionAverageBC1) ? v.consumptionAverageBC1
                 : finiteNum(v.consumptionAverage1) ? v.consumptionAverage1
                 : finiteNum(v.consumptionAverage) ? v.consumptionAverage : null;
        if (fAvg !== null && fAvg > 0 && fAvg < 1000)
            patch.fuel_x10 = Math.round(fAvg);
    } else if (field === 'consumptionAverage1BC1') {
        var f = finiteNum(v.value) ? v.value
              : finiteNum(v.consumption) ? v.consumption
              : finiteNum(v) ? v : null;
        if (f !== null && f >= 0 && f < 200)
            patch.fuel_x10 = Math.round(f * 10);
    } else if (field === 'statusConsumptionAverageElectricVehicle') {
        var eAvg = finiteNum(v.consumptionAverageElectricVehicleBC1) ? v.consumptionAverageElectricVehicleBC1
                 : finiteNum(v.consumptionAverageElectricVehicleBC2) ? v.consumptionAverageElectricVehicleBC2
                 : finiteNum(v.consumptionAverageElectricVehicle) ? v.consumptionAverageElectricVehicle : null;
        if (eAvg !== null && eAvg > 0 && eAvg < 4090)
            patch.elec_x10 = Math.round(eAvg);
    } else if (field === 'consumptionAverageElectricBC1') {
        var e = finiteNum(v.value) ? v.value
              : finiteNum(v.consumption) ? v.consumption
              : finiteNum(v) ? v : null;
        if (e !== null && e > 0 && e < 200)
            patch.elec_x10 = Math.round(e * 10);
    } else if (field === 'statusRangeTankStatus') {
        var r = finiteNum(v.range) ? v.range
              : finiteNum(v.totalRange) ? v.totalRange : null;
        if (r !== null && r >= 0 && r < 10000)
            patch.range_km = Math.round(r);
    } else if (field === 'displayRangeElectricVehicle') {
        var er = finiteNum(v.displayRangeElectricVehicle) && v.displayRangeElectricVehicle < 4090
               ? v.displayRangeElectricVehicle
               : finiteNum(v.range) ? v.range
               : finiteNum(v.electricRange) ? v.electricRange
               : finiteNum(v) ? v : null;
        if (er !== null && er > 0 && er < 4090)
            patch.ev_range_km = Math.round(er);
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseBsmLevel(raw) {
    if (typeof raw === 'number' && isFinite(raw)) {
        if (raw === 1) return 1;
        if (raw === 2 || raw === 3) return 2;
        if (raw === 0) return 0;
        return null;
    }
    if (typeof raw === 'string') {
        if (/ACUTE_WARNING/i.test(raw)) return 2;
        if (/^WARNING_/i.test(raw)) return 1;
        if (/^NO_WARNING_/i.test(raw)) return 0;
    }
    return null;
}

function parseBsm(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'requestWarningSteeringWheelExteriorMirror') {
        var lh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningLeftHand);
        var rh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningRightHand);
        if (lh !== null) patch.bsm_left = lh;
        if (rh !== null) patch.bsm_right = rh;
    } else if (field === 'assistedDrivingViewLcaInput') {
        var lcw = v.statusLaneChangeWarning;
        if (lcw && typeof lcw === 'object') {
            var lw = parseBsmLevel(lcw.statusLaneChangeWarningLeft);
            var rw = parseBsmLevel(lcw.statusLaneChangeWarningRight);
            if (lw !== null) patch.bsm_left = lw;
            if (rw !== null) patch.bsm_right = rw;
        }
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseEnergy(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'statusPowerRelativHybrid') {
        var rec = v;
        if (rec.displayActualValuePowerRelativeDrivingElectric === undefined) {
            var arr = Array.isArray(v.list) ? v.list : (Array.isArray(v.elements) ? v.elements : null);
            if (arr && arr[0]) rec = arr[0];
        }
        var dp = rec && rec.displayActualValuePowerRelativeDrivingElectric;
        var rp = rec && rec.displayActualValuePowerRelativeRecuperation;
        if (finiteNum(dp) && dp >= 0 && dp <= 254)
            patch.drive_pct = Math.round(Math.min(100, dp));
        if (finiteNum(rp) && rp >= 0 && rp <= 254)
            patch.recup_pct = Math.round(Math.min(100, rp));
    } else if (field === 'statusChargeOfBatteryHybrid') {
        var ch = finiteNum(v.displayChargingConditionHighVoltageStorage) ? v.displayChargingConditionHighVoltageStorage : null;
        if (ch !== null && ch >= 0 && ch <= 100)
            patch.hv_soc = Math.round(ch);
    } else if (field === 'statusBatteryTemperature') {
        var rawBt = v.actualValueTemperatureHighVoltageStorage;
        if (rawBt === undefined && Array.isArray(v.list) && v.list[0])
            rawBt = v.list[0].actualValueTemperatureHighVoltageStorage;
        if (finiteNum(rawBt) && rawBt >= 0 && rawBt < 254) {
            var bt = Math.round(rawBt) - 50;
            if (bt > -40 && bt < 85)
                patch.batt_c = bt;
        }
    } else if (field === 'highVoltageStorageInfoToExternal') {
        var pres = v.energyDischargeHighVoltageStoragePresentDynamic;
        var maxE = v.energyDischargeHighVoltageStorageMaximalDynamic;
        if (finiteNum(pres) && finiteNum(maxE) && maxE > 50 && maxE < 65530 && pres >= 0 && pres <= maxE)
            patch.hv_soc = Math.round((pres / maxE) * 100);
    } else if (field === 'statusEngineTemperature') {
        if (finiteNum(v.temperatureEngineDrive) && v.temperatureEngineDrive >= 0 && v.temperatureEngineDrive < 254)
            patch.coolant_c = Math.round(v.temperatureEngineDrive) - 48;
        if (finiteNum(v.temperatureEngineOilDrive) && v.temperatureEngineOilDrive >= 0 && v.temperatureEngineOilDrive < 254)
            patch.oil_c = Math.round(v.temperatureEngineOilDrive) - 48;
    } else if (field === 'statusBattery2') {
        var s12 = v.conditionBatteryChargingCondition;
        if (finiteNum(s12) && s12 >= 0 && s12 <= 100)
            patch.soc12 = Math.round(s12);
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseBsmLevel(raw) {
    if (typeof raw === 'number' && isFinite(raw)) {
        if (raw === 1) return 1;
        if (raw === 2 || raw === 3) return 2;
        if (raw === 0) return 0;
        return null;
    }
    if (typeof raw === 'string') {
        if (/ACUTE_WARNING/i.test(raw)) return 2;
        if (/^WARNING_/i.test(raw)) return 1;
        if (/^NO_WARNING_/i.test(raw)) return 0;
    }
    return null;
}

function parseBsm(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'requestWarningSteeringWheelExteriorMirror') {
        var lh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningLeftHand);
        var rh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningRightHand);
        if (lh !== null) patch.bsm_left = lh;
        if (rh !== null) patch.bsm_right = rh;
    } else if (field === 'assistedDrivingViewLcaInput') {
        var lcw = v.statusLaneChangeWarning;
        if (lcw && typeof lcw === 'object') {
            var lw = parseBsmLevel(lcw.statusLaneChangeWarningLeft);
            var rw = parseBsmLevel(lcw.statusLaneChangeWarningRight);
            if (lw !== null) patch.bsm_left = lw;
            if (rw !== null) patch.bsm_right = rw;
        }
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function pickWheelArray(v) {
    if (Array.isArray(v)) return v;
    if (!v || typeof v !== 'object') return null;
    if (Array.isArray(v.values)) return v.values;
    if (Array.isArray(v.tyres)) return v.tyres;
    if (Array.isArray(v.wheels)) return v.wheels;
    var keys = [
        ['actualValuePressureTyreFLH', 'actualValuePressureTyreFRH', 'actualValuePressureTyreRLH', 'actualValuePressureTyreRRH'],
        ['targetPressureTyreFLH', 'targetPressureTyreFRH', 'targetPressureTyreRLH', 'targetPressureTyreRRH'],
        ['actualValueTemperatureTyreFLH', 'actualValueTemperatureTyreFRH', 'actualValueTemperatureTyreRLH', 'actualValueTemperatureTyreRRH'],
        ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'],
        ['fl', 'fr', 'rl', 'rr'],
        ['FL', 'FR', 'RL', 'RR']
    ];
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k[0] in v || k[1] in v || k[2] in v || k[3] in v)
            return [v[k[0]], v[k[1]], v[k[2]], v[k[3]]];
    }
    return null;
}

function parseTpms(field, v, prevTargets, prevPress) {
    var arr = pickWheelArray(v);
    if (!arr) return null;
    var isRawStruct = v && !Array.isArray(v) && (
        'actualValuePressureTyreFLH' in v ||
        'targetPressureTyreFLH' in v ||
        'actualValueTemperatureTyreFLH' in v
    );
    var patch = {};
    var i;
    if (field === 'statusTyrePressure') {
        var p = [-1, -1, -1, -1];
        for (i = 0; i < 4; i++) {
            var rawP = arr[i] && typeof arr[i] === 'object' ? arr[i].pressure : arr[i];
            if (isRawStruct)
                p[i] = (finiteNum(rawP) && rawP > 0 && rawP < 100) ? Math.round(rawP * 10) : -1;
            else
                p[i] = normalizePressKpa(rawP);
        }
        patch.tpms_p = p;
    } else if (field === 'statusTargetTyrePressure') {
        var tp = [-1, -1, -1, -1];
        for (i = 0; i < 4; i++) {
            var rawT = arr[i] && typeof arr[i] === 'object' ? arr[i].pressure : arr[i];
            if (isRawStruct)
                tp[i] = (finiteNum(rawT) && rawT > 0 && rawT < 100) ? Math.round(rawT * 10) : -1;
            else
                tp[i] = normalizePressKpa(rawT);
        }
        patch.tpms_target = tp;
    } else if (field === 'statusTyreTemperature') {
        var tc = [-999, -999, -999, -999];
        for (i = 0; i < 4; i++) {
            var rawC = arr[i] && typeof arr[i] === 'object' ? arr[i].temperature : arr[i];
            if (isRawStruct)
                tc[i] = (finiteNum(rawC) && rawC > 0 && rawC < 200) ? Math.round(rawC - 50) : -999;
            else
                tc[i] = normalizeTempC(rawC);
        }
        patch.tpms_t = tc;
    }
    var curP = patch.tpms_p || prevPress || [-1, -1, -1, -1];
    var curT = patch.tpms_target || prevTargets || [-1, -1, -1, -1];
    if (patch.tpms_p || patch.tpms_target) {
        var w = [0, 0, 0, 0];
        for (i = 0; i < 4; i++) {
            if (curP[i] > 0 && ((curT[i] > 0 && (curT[i] - curP[i] >= 30 || curP[i] * 100 < curT[i] * 85)) || curP[i] < 180))
                w[i] = 1;
        }
        patch.tpms_w = w;
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseBsmLevel(raw) {
    if (typeof raw === 'number' && isFinite(raw)) {
        if (raw === 1) return 1;
        if (raw === 2 || raw === 3) return 2;
        if (raw === 0) return 0;
        return null;
    }
    if (typeof raw === 'string') {
        if (/ACUTE_WARNING/i.test(raw)) return 2;
        if (/^WARNING_/i.test(raw)) return 1;
        if (/^NO_WARNING_/i.test(raw)) return 0;
    }
    return null;
}

function parseBsm(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'requestWarningSteeringWheelExteriorMirror') {
        var lh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningLeftHand);
        var rh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningRightHand);
        if (lh !== null) patch.bsm_left = lh;
        if (rh !== null) patch.bsm_right = rh;
    } else if (field === 'assistedDrivingViewLcaInput') {
        var lcw = v.statusLaneChangeWarning;
        if (lcw && typeof lcw === 'object') {
            var lw = parseBsmLevel(lcw.statusLaneChangeWarningLeft);
            var rw = parseBsmLevel(lcw.statusLaneChangeWarningRight);
            if (lw !== null) patch.bsm_left = lw;
            if (rw !== null) patch.bsm_right = rw;
        }
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseMedia(v) {
    if (typeof v === 'string') {
        if (/PLAY/i.test(v) && !/PAUSE|STOP|UNKNOWN/i.test(v)) return { playing: 1 };
        if (/PAUSE|STOP/i.test(v)) return { playing: 0 };
        return null;
    }
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) {
            var entry = v[i];
            if (!entry) continue;
            var ek = typeof entry.key === 'string' ? entry.key
                   : (entry.key === 3 ? 'TITLE'
                   : entry.key === 5 ? 'ARTIST'
                   : entry.key === 17 ? 'COVER_FILE' : '');
            if (!ek) continue;
            var sv = entry.value && typeof entry.value.stringValue === 'string' ? entry.value.stringValue : '';
            if (ek === 'TITLE') patch.title = cleanText(sv);
            else if (ek === 'ARTIST') patch.artist = cleanText(sv);
            else if (ek === 'COVER_FILE') patch.cover_file = sv.replace(/\0/g, '').trim();
        }
        return Object.keys(patch).length ? patch : null;
    }
    if (typeof v.COVER_FILE === 'string') patch.cover_file = v.COVER_FILE.replace(/\0/g, '').trim();
    else if (typeof v.coverFile === 'string') patch.cover_file = v.coverFile.replace(/\0/g, '').trim();
    var title = v.title || v.trackName || v.songTitle || (v.track && v.track.title);
    var artist = v.artist || v.artistName || (v.track && v.track.artist);
    if (typeof title === 'string') patch.title = cleanText(title);
    if (typeof artist === 'string') patch.artist = cleanText(artist);
    if (typeof v.playing === 'boolean') patch.playing = v.playing ? 1 : 0;
    else if (typeof v.playbackState === 'string')
        patch.playing = (/PLAY/i.test(v.playbackState) && !/PAUSE|STOP/i.test(v.playbackState)) ? 1 : 0;
    else if (typeof v.playerState === 'string')
        patch.playing = (/PLAY/i.test(v.playerState) && !/PAUSE|STOP/i.test(v.playerState)) ? 1 : 0;
    else if (finiteNum(v.state))
        patch.playing = v.state === 1 ? 1 : 0;
    if (finiteNum(v.elapsed) && v.elapsed >= 0 && v.elapsed < 86400000)
        patch.pos_s = Math.floor(v.elapsed / 1000);
    if (finiteNum(v.total) && v.total >= 0 && v.total < 86400000)
        patch.dur_s = Math.floor(v.total / 1000);
    var pos = finiteNum(v.position) ? v.position
            : finiteNum(v.elapsedTime) ? v.elapsedTime
            : finiteNum(v.pos_s) ? v.pos_s : null;
    var dur = finiteNum(v.duration) ? v.duration
            : finiteNum(v.totalTime) ? v.totalTime
            : finiteNum(v.dur_s) ? v.dur_s : null;
    if (pos !== null && pos >= 0 && pos < 86400) patch.pos_s = Math.round(pos);
    if (dur !== null && dur >= 0 && dur < 86400) patch.dur_s = Math.round(dur);
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function parseBsmLevel(raw) {
    if (typeof raw === 'number' && isFinite(raw)) {
        if (raw === 1) return 1;
        if (raw === 2 || raw === 3) return 2;
        if (raw === 0) return 0;
        return null;
    }
    if (typeof raw === 'string') {
        if (/ACUTE_WARNING/i.test(raw)) return 2;
        if (/^WARNING_/i.test(raw)) return 1;
        if (/^NO_WARNING_/i.test(raw)) return 0;
    }
    return null;
}

function parseBsm(field, v) {
    if (!v || typeof v !== 'object') return null;
    var patch = {};
    if (field === 'requestWarningSteeringWheelExteriorMirror') {
        var lh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningLeftHand);
        var rh = parseBsmLevel(v.requestExteriorMirrorDisplayWarningRightHand);
        if (lh !== null) patch.bsm_left = lh;
        if (rh !== null) patch.bsm_right = rh;
    } else if (field === 'assistedDrivingViewLcaInput') {
        var lcw = v.statusLaneChangeWarning;
        if (lcw && typeof lcw === 'object') {
            var lw = parseBsmLevel(lcw.statusLaneChangeWarningLeft);
            var rw = parseBsmLevel(lcw.statusLaneChangeWarningRight);
            if (lw !== null) patch.bsm_left = lw;
            if (rw !== null) patch.bsm_right = rw;
        }
    }
    return Object.keys(patch).length ? patch : null;
}

function parseDaaBlindSpot(v, speedKmh) {
    if (!v || typeof v !== 'object') return null;
    if (typeof speedKmh === 'number' && speedKmh < 15) {
        return { bsm_left: 0, bsm_right: 0, near: [] };
    }
    var pos = v.objectPosition;
    if (!pos || !Array.isArray(pos.objectPositionInfo)) return null;
    var n = finiteNum(pos.numberOfObjects) ? Math.min(pos.numberOfObjects, pos.objectPositionInfo.length) : pos.objectPositionInfo.length;
    var left = 0, right = 0, near = [];
    for (var i = 0; i < n; i++) {
        var o = pos.objectPositionInfo[i];
        if (!o || (finiteNum(o.objectPositionInfoInvalidFlags) && o.objectPositionInfoInvalidFlags !== 0))
            continue;
        var px = o.positionX, py = o.positionY;
        if (!finiteNum(px) || !finiteNum(py)) continue;
        if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
            near.push(px.toFixed(1) + ',' + py.toFixed(1));
        if (px >= -8.0 && px <= 2.5) {
            if (py >= 1.8 && py <= 4.8) left = 1;
            else if (py <= -1.8 && py >= -4.8) right = 1;
        }
    }
    return { bsm_left: left, bsm_right: right, near: near };
}

function parseSichtAbsichtBlindSpot(v, speedKmh) {
    var sc = (v && v.scene) ? v.scene : v;
    if (!sc || typeof sc !== 'object') return null;
    var ego = sc.egoVehicle;
    var spd = (ego && finiteNum(ego.absoluteVelocityX)) ? Math.abs(ego.absoluteVelocityX) * 3.6 : speedKmh;
    var left = 0, right = 0, near = [];
    var lsa = ego && ego.lsaState;
    if (lsa && typeof lsa === 'object') {
        var dl = lsa.laneMarkingDisplayLeft;
        var dr = lsa.laneMarkingDisplayRight;
        if (dl === 'VISIBLE_WARNING_LANE_CHANGE' || dl === 3) left = 2;
        else if (dl === 'VISIBLE_WARNING_LANE_DEPARTURE' || dl === 4) left = 1;
        if (dr === 'VISIBLE_WARNING_LANE_CHANGE' || dr === 3) right = 2;
        else if (dr === 'VISIBLE_WARNING_LANE_DEPARTURE' || dr === 4) right = 1;
    }
    if ((typeof spd !== 'number' || spd >= 15) && Array.isArray(sc.detectedObjects)) {
        for (var i = 0; i < sc.detectedObjects.length; i++) {
            var o = sc.detectedObjects[i];
            if (!o || o.classification === 'UNKNOWN' || o.classification === 255) continue;
            var px = o.positionX, py = o.positionY;
            if (!finiteNum(px) || !finiteNum(py)) continue;
            if (Math.abs(px) < 15 && Math.abs(py) < 8 && near.length < 4)
                near.push(px.toFixed(1) + ',' + py.toFixed(1));
            if (px >= -10.0 && px <= 3.5) {
                var warn = (o.highlighting === 'WARNING' || o.highlighting === 2) ? 2 : 1;
                if (py >= 1.5 && py <= 5.2 && warn > left) left = warn;
                else if (py <= -1.5 && py >= -5.2 && warn > right) right = warn;
            }
        }
    }
    return { bsm_left: left, bsm_right: right, near: near, spd: spd };
}

function formatSharedFile(s) {
    var lines = [
        'page=' + s.page,
        'trip_km_x10=' + s.trip_km_x10,
        'drive_min=' + s.drive_min,
        'fuel_x10=' + s.fuel_x10,
        'inst_fuel_x10=' + s.inst_fuel_x10,
        'elec_x10=' + s.elec_x10,
        'inst_elec_x10=' + s.inst_elec_x10,
        'range_km=' + s.range_km,
        'ev_range_km=' + s.ev_range_km,
        'hv_soc=' + s.hv_soc,
        'batt_c=' + s.batt_c,
        'drive_pct=' + s.drive_pct,
        'recup_pct=' + s.recup_pct,
        'oil_c=' + s.oil_c,
        'coolant_c=' + s.coolant_c,
        'soc12=' + s.soc12,
        'playing=' + s.playing,
        'pos_s=' + s.pos_s,
        'dur_s=' + s.dur_s,
        'cover_rev=' + (s.cover_rev || 0),
        'bsm_left=' + (s.bsm_left || 0),
        'bsm_right=' + (s.bsm_right || 0),
        'turn_sig=' + (s.turn_sig || 0),
        'title=' + cleanText(s.title),
        'artist=' + cleanText(s.artist)
    ];
    for (var i = 0; i < 4; i++) {
        lines.push('tpms_p' + i + '=' + s.tpms_p[i]);
        lines.push('tpms_target' + i + '=' + s.tpms_target[i]);
        lines.push('tpms_t' + i + '=' + s.tpms_t[i]);
        lines.push('tpms_w' + i + '=' + s.tpms_w[i]);
    }
    return lines.join('\n') + '\n';
}

function writeAtomicBytes(filePath, buf, mode) {
    var tmp = filePath + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, buf, { mode: mode || 0o644 });
    try { fs.chmodSync(tmp, mode || 0o644); } catch (e) {}
    fs.renameSync(tmp, filePath);
}

function fnv1aHash(buf) {
    if (!buf || !buf.length) return 'empty';
    var h = 2166136261;
    for (var i = 0; i < buf.length; i++) {
        h ^= buf[i];
        h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return buf.length + ':' + h.toString(16);
}

function toBytesBuffer(raw) {
    if (!raw) return null;
    if (Buffer.isBuffer(raw)) return raw;
    if (raw instanceof Uint8Array) return Buffer.from(raw);
    if (Array.isArray(raw)) return Buffer.from(raw);
    if (typeof raw === 'string' && raw.length) {
        try { return Buffer.from(raw, 'base64'); } catch (e) { return null; }
    }
    if (typeof raw === 'object') {
        if (Buffer.isBuffer(raw.data)) return raw.data;
        if (Array.isArray(raw.data)) return Buffer.from(raw.data);
        if (raw.value) return toBytesBuffer(raw.value);
    }
    return null;
}

function normArtId(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object') {
        if (typeof v.value === 'number' || typeof v.value === 'string') return String(v.value);
        if (v.high !== undefined || v.low !== undefined) return String(v.high || 0) + ':' + String(v.low || 0);
        try { return JSON.stringify(v); } catch (e) { return ''; }
    }
    return '';
}

function createCoverManager(opts) {
    var outPath = (opts && opts.coverPath) || COVER_PATH;
    var onRev = opts && opts.onRev;
    var rev = 0;
    var lastHash = '';
    var chunkState = null;
    var fileSeq = 0;

    function clearCover(nowMs) {
        chunkState = null;
        if (!lastHash && rev === 0) return false;
        lastHash = '';
        rev = 0;
        try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch (e) {}
        if (onRev) onRev(rev, nowMs);
        return true;
    }

    function applyBytes(buf, nowMs) {
        if (!buf || !buf.length || buf.length > MAX_COVER_BYTES) return false;
        var h = fnv1aHash(buf);
        if (h === lastHash && rev > 0) return false;
        lastHash = h;
        rev++;
        try { writeAtomicBytes(outPath, buf, 0o644); } catch (e) { return false; }
        if (onRev) onRev(rev, nowMs);
        return true;
    }

    function feedCoverArt(v, nowMs) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
        if (v.sink === 1 || v.sink === 2 || v.sink === 'FOND_LEFT' || v.sink === 'FOND_RIGHT')
            return false;
        var chunk = toBytesBuffer(v.coverArt);
        var cid = normArtId(v.coverArtId) + ':' + normArtId(v.trackId);
        var totalSize = finiteNum(v.totalSize) ? v.totalSize : (chunk ? chunk.length : 0);
        var offset = (finiteNum(v.offset) && v.offset >= 0) ? v.offset : 0;
        if (!chunk || !chunk.length || totalSize <= 0) {
            /* Ignore transient empty/zero-size coverArt refreshes from BMW
             * HmiMediaState while playing so album art never flickers away;
             * explicit clearCover() (or empty media state) clears it instead. */
            if (totalSize === 0 && opts && opts.clearOnEmpty) clearCover(nowMs);
            return false;
        }
        if (totalSize > MAX_COVER_BYTES) return false;
        if (offset === 0 && chunk.length >= totalSize) {
            chunkState = null;
            var full = chunk.length === totalSize ? chunk : chunk.slice(0, totalSize);
            return applyBytes(full, nowMs);
        }
        if (offset === 0 || !chunkState || chunkState.id !== cid || chunkState.totalSize !== totalSize) {
            chunkState = { id: cid, totalSize: totalSize, buf: Buffer.alloc(totalSize), written: 0 };
        }
        var copyLen = Math.max(0, Math.min(chunk.length, chunkState.totalSize - offset));
        if (copyLen > 0) {
            chunk.copy(chunkState.buf, offset, 0, copyLen);
            chunkState.written = Math.max(chunkState.written, offset + copyLen);
        }
        if (chunkState.written >= chunkState.totalSize) {
            var doneBuf = chunkState.buf;
            chunkState = null;
            return applyBytes(doneBuf, nowMs);
        }
        return false;
    }

    function loadCoverFile(filePath, nowMs) {
        if (!filePath || typeof filePath !== 'string' || filePath.length > 360) return;
        var seq = ++fileSeq;
        fs.stat(filePath, function (err, st) {
            if (err || !st || !st.isFile() || st.size <= 0 || st.size > MAX_COVER_BYTES || seq !== fileSeq)
                return;
            fs.readFile(filePath, function (err2, buf) {
                if (err2 || !buf || seq !== fileSeq) return;
                applyBytes(buf, nowMs || Date.now());
            });
        });
    }

    return {
        feedCoverArt: feedCoverArt,
        loadCoverFile: loadCoverFile,
        applyBytes: applyBytes,
        clearCover: clearCover,
        rev: function () { return rev; }
    };
}

function writeAtomic(filePath, content, mode) {
    var tmp = filePath + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: mode || 0o644 });
    try { fs.chmodSync(tmp, mode || 0o644); } catch (e) {}
    fs.renameSync(tmp, filePath);
}

function loadSavedPage() {
    try {
        var raw = fs.readFileSync(STATE_PATH, 'utf8').trim();
        if (PAGES.indexOf(raw) >= 0) return raw;
    } catch (e) {}
    return 'trip';
}

function savePage(page) {
    try {
        var dir = path.dirname(STATE_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        writeAtomic(STATE_PATH, page + '\n', 0o644);
    } catch (e) {}
}

function main() {
    var liveSpeedKmh = 0, lastInjRaw = null, lastInjT = 0;
    var fesRpm = 0, fesTrqNm = 0, fesPwrKw = 0, fesCrank = 0, fesSeen = false;
    var effMode = 0, effLive = false;
    var acCompRaw = -1, kombiAcRep = 0;
    var probe = process.argv.indexOf('--probe') >= 0;
    var someip = require('/usr/lib/someip.node');
    var pmgSchema = require('./pmg_schema.js');
    var all = JSON.parse(fs.readFileSync(IFACES, 'utf8'));

    var initialPage = probe ? 'trip' : loadSavedPage();
    var sm = createStateMachine(initialPage, function (snap, reason) {
        if (probe) return;
        try {
            writeAtomic(OUT_PATH, formatSharedFile(snap), 0o644);
            if (reason === 'page') savePage(snap.page);
        } catch (e) {
            console.error('[bc_feed] write failed:', e.message);
        }
    });
    if (!probe) sm.emitNow(Date.now(), 'init');
    var coverMgr = createCoverManager({
        coverPath: COVER_PATH,
        onRev: function (rev, nowMs) {
            if (probe) return;
            sm.updateData({ cover_rev: rev }, nowMs || Date.now());
        }
    });

    function logProbe(svc, field, val) {
        if (!probe) return;
        console.log('[probe] ' + svc + '.' + field + ' = ' + JSON.stringify(val));
    }

    function subscribeSvc(label, svcName, instance, fields, pollFields, handler) {
        var schema;
        try { schema = pmgSchema(all, svcName); } catch (e) {
            console.log('[bc_feed] schema missing for ' + svcName + ': ' + e.message);
            return Promise.resolve();
        }
        var availFields = fields.filter(function (f) { return !!(schema.fields && schema.fields[f]); });
        var availEvents = fields.filter(function (f) { return !!(schema.events && schema.events[f]); });
        return Promise.resolve(someip.buildProxy(schema, instance))
            .then(function (p) { return p.init().then(function () { return p; }); })
            .then(function (p) {
                console.log('[bc_feed] ' + label + ' ready (fields=' + availFields.length +
                            ', events=' + availEvents.length + ')');
                availFields.concat(availEvents).forEach(function (f) {
                    Promise.resolve(p.subscribe({
                        name: f,
                        onReceive: function (v) {
                            logProbe(label, f, v);
                            handler(f, v);
                        }
                    })).catch(function (e) {
                        console.log('[bc_feed] ' + label + ' sub ' + f + ': ' + e);
                    });
                });
                if (pollFields && pollFields.length) {
                    var poll = function () {
                        pollFields.forEach(function (f) {
                            if (!(schema.fields && schema.fields[f])) return;
                            Promise.resolve(p.getValue(f, CALL_MS)).then(function (v) {
                                if (v !== undefined && v !== null) {
                                    logProbe(label, f, v);
                                    handler(f, v);
                                }
                            }, function () {});
                        });
                    };
                    poll();
                    setInterval(poll, POLL_MS);
                }
            }).catch(function (e) {
                console.log('[bc_feed] ' + label + ' attach failed: ' + e);
            });
    }

    var sichtLogAt = 0, lastBsmL = -1, lastBsmR = -1;
    var autoDash = { hasCamera: false, hasM: false, settled: false, lastSent: null };
    function isMDriveActive(v) {
        if (!v || typeof v !== 'object') return false;
        var bad = {
            SIGNAL_UNBEFUELLT: 1, SIGNAL_UNGUELTIG: 1, NICHT_AKTIV: 1,
            KEIN_WERT: 1, DUNKELSCHALTUNG: 1, UNAVAILABLE: 1, OFF: 1, INVALID: 1
        };
        var keys = Object.keys(v);
        for (var i = 0; i < keys.length; i++) {
            var val = v[keys[i]];
            if (typeof val === 'string' && val.length && !bad[val]) return true;
        }
        return false;
    }
    function pushAutoPreset() {
        if (probe || !autoDash.settled) return;
        var preset = (autoDash.hasM && autoDash.hasCamera) ? 'both'
            : autoDash.hasCamera ? 'camera'
            : autoDash.hasM ? 'm'
            : 'none';
        if (preset === autoDash.lastSent) return;
        autoDash.lastSent = preset;
        console.log('[bc_feed] auto layout_preset=' + preset +
                    ' (camera=' + (autoDash.hasCamera ? 1 : 0) +
                    ', m=' + (autoDash.hasM ? 1 : 0) + ')');
        try {
            var c = net.createConnection(PATCH_SOCK);
            c.on('connect', function () {
                c.end(JSON.stringify({ cmd: 'layout', layout_preset: preset }) + '\n');
            });
            c.on('error', function (e) {
                console.log('[bc_feed] auto layout_preset send err: ' + (e && e.message || e));
                autoDash.lastSent = null;
            });
        } catch (e) {
            autoDash.lastSent = null;
        }
    }
    var cam34 = createCam34Controller(null);
    var turnTracker = createTurnSignalTracker(function (sig) {
        sm.updateData({ turn_sig: sig }, Date.now());
        cam34.onTurn(sig);
    }, 1500);
    if (!probe) {
        try {
            var icamSchema = pmgSchema(all, ICAM2_SVC);
            try {
                /* BMW's ICAM2 ECU serves CameraProxy's clientAttach(id=5)/clientDetach(id=6)
                 * directly on ICAM2Proxy (serviceId 63370), matching oap_drive_recorder. */
                var camSchema = pmgSchema(all, CAM_SVC);
                if (camSchema && camSchema.methods) {
                    if (camSchema.methods.clientAttach && !icamSchema.methods.clientAttach)
                        icamSchema.methods.clientAttach = camSchema.methods.clientAttach;
                    if (camSchema.methods.clientDetach && !icamSchema.methods.clientDetach)
                        icamSchema.methods.clientDetach = camSchema.methods.clientDetach;
                }
            } catch (ce) {
                console.log('[bc_feed] CameraProxy method merge skip:', ce.message);
            }
            Promise.resolve(someip.buildProxy(icamSchema, '1'))
                .then(function (p) { return p.init().then(function () { return p; }); })
                .then(function (p) {
                    console.log('[bc_feed] ICAM2Proxy ready (clientAttach=' +
                                !!(icamSchema.methods && icamSchema.methods.clientAttach) + ')');
                    cam34.attachProxy(p);
                    cam34.attachCamProxy(p);
                    Promise.resolve(p.getValue('currentState', CALL_MS)).then(function (v) {
                        cam34.onState(v);
                    }, function () {});
                    Promise.resolve(p.subscribe({
                        name: 'currentState',
                        onReceive: function (v) { cam34.onState(v); }
                    })).catch(function (e) {
                        console.log('[bc_feed] ICAM2Proxy sub err:', e);
                    });
                }).catch(function (e) {
                    console.log('[bc_feed] ICAM2Proxy attach failed:', e);
                });
        } catch (e) {
            console.log('[bc_feed] ICAM2Proxy schema err:', e.message);
        }
    }
    var tasks = [
        subscribeSvc('Light', LIGHT_SVC, '1',
            ['IndicatorSteeringColumn', 'IndicatorSteeringColumnComplete',
             'StatusFunctionsIndicators', 'StatusFunctionsIndicators2'],
            [],
            function (f, v) {
                if (f === 'StatusFunctionsIndicators' || f === 'StatusFunctionsIndicators2') {
                    turnTracker.feed(f, v);
                    return;
                }
                sm.onStalk(v, Date.now());
            }),
        subscribeSvc('KombiIF', KOMBI_SVC, '1',
            ['statusBordcomputerTravelData', 'statusBordcomputerAverage',
             'statusConsumptionAverageElectricVehicle', 'statusRangeTankStatus', 'displayRangeElectricVehicle', 'statusECORange',
             'statusDisplayElectricalPowerDistribution'],
            ['statusBordcomputerTravelData', 'statusBordcomputerAverage',
             'statusConsumptionAverageElectricVehicle', 'statusRangeTankStatus', 'displayRangeElectricVehicle', 'statusECORange'],
            function (f, v) {
                if (f === 'statusDisplayElectricalPowerDistribution') {
                    if (v && finiteNum(v.displayRepartitionAirConditioningElectricPower) &&
                        v.displayRepartitionAirConditioningElectricPower >= 0 && v.displayRepartitionAirConditioningElectricPower < 254) {
                        kombiAcRep = v.displayRepartitionAirConditioningElectricPower;
                    }
                    return;
                }
                var patch = parseKombi(f, v);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('TPMS', TPMS_SVC, '1',
            ['statusTyrePressure', 'statusTargetTyrePressure', 'statusTyreTemperature'],
            ['statusTyrePressure', 'statusTargetTyrePressure', 'statusTyreTemperature'],
            function (f, v) {
                var cur = sm.state();
                var patch = parseTpms(f, v, cur.tpms_target, cur.tpms_p);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('MediaPlayer', MEDIA_PLAYER_SVC, 'CarPlayMedia',
            ['currentItemMetadata', 'currentItemTime', 'playerState'],
            ['currentItemMetadata', 'currentItemTime', 'playerState'],
            function (f, v) {
                var patch = parseMedia(v);
                if (!patch) return;
                var cf = patch.cover_file;
                delete patch.cover_file;
                if (Object.keys(patch).length) sm.updateData(patch, Date.now());
                if (cf) coverMgr.loadCoverFile(cf, Date.now());
            }),
        subscribeSvc('HmiMediaState', HMI_MEDIA_SVC, 'HMI_CID',
            ['coverArt'],
            ['coverArt'],
            function (f, v) {
                if (f === 'coverArt') coverMgr.feedCoverArt(v, Date.now());
            }),
        subscribeSvc('Efficiencytainment2', EFF_SVC, '1',
            ['statusPowerRelativHybrid', 'statusChargeOfBatteryHybrid', 'statusBatteryTemperature', 'statusOperatingModeHybrid'],
            ['statusPowerRelativHybrid', 'statusChargeOfBatteryHybrid', 'statusBatteryTemperature'],
            function (f, v) {
                if (f === 'statusOperatingModeHybrid' && v && finiteNum(v.displayOperatingModeDriveHybrid)) {
                    effMode = v.displayOperatingModeDriveHybrid;
                    return;
                }
                var patch = parseEnergy(f, v);
                if (patch) {
                    if (patch.drive_pct !== undefined || patch.recup_pct !== undefined) {
                        var cur = sm.state();
                        var dp = patch.drive_pct !== undefined ? patch.drive_pct : cur.drive_pct;
                        var rp = patch.recup_pct !== undefined ? patch.recup_pct : cur.recup_pct;
                        if (dp >= 0 && rp >= 0 && dp === rp) {
                            if (fesSeen) {
                                /* On BEVs where statusPowerRelativHybrid stays at 15/15 baseline,
                                 * let FES.displaySportPowertrain drive real-time energy metrics. */
                                delete patch.drive_pct;
                                delete patch.recup_pct;
                            } else {
                                patch.inst_elec_x10 = 0;
                            }
                        } else if (dp >= 0 && rp >= 0) {
                            effLive = true;
                            if (rp > dp && rp > 0) {
                                patch.inst_elec_x10 = 0;
                            } else if (dp > rp) {
                                var netPct = dp - rp;
                                var kwh100 = (liveSpeedKmh > 2)
                                    ? Math.min(60.0, Math.max(0.0, ((netPct * 1.4) / liveSpeedKmh) * 100.0))
                                    : Math.min(60.0, netPct * 0.7);
                                patch.inst_elec_x10 = Math.round(kwh100 * 10);
                            }
                        }
                    }
                    if (Object.keys(patch).length) sm.updateData(patch, Date.now());
                }
            }),
        subscribeSvc('FES', FES_SVC, '1',
            ['displaySportPowertrain', 'statusActualValueTorque2'],
            [],
            function (f, v) {
                if (!v || typeof v !== 'object') return;
                if (f === 'statusActualValueTorque2' && finiteNum(v.actualValueTorqueCrankshaft)) {
                    var c = v.actualValueTorqueCrankshaft;
                    if (c >= 0 && c < 4095) fesCrank = (c - 2047) * 0.5;
                    return;
                }
                if (f !== 'displaySportPowertrain') return;
                if (finiteNum(v.displaySportRpmEmachine) && v.displaySportRpmEmachine >= 0 && v.displaySportRpmEmachine < 65535)
                    fesRpm = v.displaySportRpmEmachine;
                if (finiteNum(v.displaySportTorquePowertrain) && v.displaySportTorquePowertrain >= 0 && v.displaySportTorquePowertrain <= 4094)
                    fesTrqNm = Math.max(0, v.displaySportTorquePowertrain - 2047);
                if (finiteNum(v.displaySportPowerPowertrain) && v.displaySportPowerPowertrain >= 0 && v.displaySportPowerPowertrain <= 4094)
                    fesPwrKw = Math.max(0, v.displaySportPowerPowertrain - 2047);
                fesSeen = true;
                if (effLive) return;
                sm.updateData(computeFesEnergy({
                    speedKmh: liveSpeedKmh, rpm: fesRpm, trqNm: fesTrqNm, pwrKw: fesPwrKw,
                    crankNm: fesCrank, effMode: effMode, acCompRaw: acCompRaw, kombiAcRep: kombiAcRep
                }), Date.now());
            }),
        subscribeSvc('Climate2', CLIMATE2_SVC, '1',
            ['statusActualValuePowerACCompressor'],
            [],
            function (f, v) {
                if (f === 'statusActualValuePowerACCompressor' && v && finiteNum(v.actualValuePowerACCompressor)) {
                    var p = v.actualValuePowerACCompressor;
                    if (p >= 0 && p < 255) acCompRaw = p;
                }
            }),
        subscribeSvc('CDS', CDS_SVC, '1',
            ['statusEngineTemperature', 'statusBattery2'],
            ['statusEngineTemperature', 'statusBattery2'],
            function (f, v) {
                var patch = parseEnergy(f, v);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('Vehicle2', VEH2_SVC, '1',
            ['highVoltageStorageInfoToExternal', 'statusCarSpeed2'],
            ['highVoltageStorageInfoToExternal'],
            function (f, v) {
                if (f === 'statusCarSpeed2' && v && finiteNum(v.speedVehicleCentreOfGravity)) {
                    if (v.speedVehicleCentreOfGravity >= 0 && v.speedVehicleCentreOfGravity < 65535)
                        liveSpeedKmh = v.speedVehicleCentreOfGravity / 64.0;
                    var cur = sm.state();
                    if (!fesSeen && cur.drive_pct > cur.recup_pct && liveSpeedKmh > 2) {
                        var kwh100 = Math.min(60.0, Math.max(0.0, (((cur.drive_pct - cur.recup_pct) * 1.4) / liveSpeedKmh) * 100.0));
                        sm.updateData({ inst_elec_x10: Math.round(kwh100 * 10) }, Date.now());
                    }
                    return;
                }
                var patch = parseEnergy(f, v);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('CDS2', CDS2_SVC, '1',
            ['statusInjectionVolume'],
            ['statusInjectionVolume'],
            function (f, v) {
                if (f !== 'statusInjectionVolume' || !v || !finiteNum(v.injectionVolumeFuelEngine)) return;
                var raw = v.injectionVolumeFuelEngine;
                var nowMs = Date.now();
                if (raw >= 0 && raw < 65535 && lastInjRaw !== null && lastInjT > 0) {
                    var dtS = (nowMs - lastInjT) / 1000;
                    if (dtS >= 0.2 && dtS <= 5.0) {
                        var delta = raw >= lastInjRaw ? (raw - lastInjRaw) : ((raw - lastInjRaw + 65536) % 65536);
                        if (liveSpeedKmh > 15 && delta === 0 && dtS >= 0.8) {
                            sm.updateData({ inst_fuel_x10: 0 }, nowMs);
                        } else if (liveSpeedKmh > 2 && delta > 0 && delta < 40000) {
                            var lPerHr = (delta / dtS) * 0.0036;
                            var l100 = Math.min(30.0, Math.max(0.0, (lPerHr / liveSpeedKmh) * 100.0));
                            sm.updateData({ inst_fuel_x10: Math.round(l100 * 10) }, nowMs);
                        } else if (liveSpeedKmh <= 2) {
                            sm.updateData({ inst_fuel_x10: 0 }, nowMs);
                        }
                        lastInjRaw = raw;
                        lastInjT = nowMs;
                    } else if (dtS > 5.0) {
                        lastInjRaw = raw;
                        lastInjT = nowMs;
                    }
                } else if (raw >= 0 && raw < 65535) {
                    lastInjRaw = raw;
                    lastInjT = nowMs;
                }
            }),
        subscribeSvc('LateralCollisionAvoidance', LCA_SVC, '1',
            ['requestWarningSteeringWheelExteriorMirror'],
            [],
            function (f, v) {
                var patch = parseBsm(f, v);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('AssistedDrivingViewLCA', ADV_LCA_SVC, '1',
            ['assistedDrivingViewLcaInput'],
            [],
            function (f, v) {
                var patch = parseBsm(f, v);
                if (patch) sm.updateData(patch, Date.now());
            }),
        subscribeSvc('SichtAbsicht', SICHT_SVC, 'Main_Instance',
            ['cyclicSceneUpdate'],
            [],
            function (f, v) {
                if (f !== 'cyclicSceneUpdate') return;
                if (!autoDash.hasCamera) {
                    autoDash.hasCamera = true;
                    pushAutoPreset();
                }
                var res = parseSichtAbsichtBlindSpot(v, liveSpeedKmh);
                if (!res) return;
                if (res.near.length && Date.now() - sichtLogAt > 2000) {
                    sichtLogAt = Date.now();
                    console.log('[bc_feed] Sicht near(x,y): ' + res.near.join(' | ') +
                                ' spd=' + Math.round(res.spd || 0) +
                                ' bsm=' + res.bsm_left + '/' + res.bsm_right);
                }
                if (lastBsmL !== res.bsm_left || lastBsmR !== res.bsm_right) {
                    lastBsmL = res.bsm_left;
                    lastBsmR = res.bsm_right;
                    sm.updateData({ bsm_left: res.bsm_left, bsm_right: res.bsm_right }, Date.now());
                }
            }),
        subscribeSvc('MDrive', MDRIVE_SVC, '1',
            ['controlDisplayMSystems'],
            [],
            function (f, v) {
                if (!autoDash.hasM && isMDriveActive(v)) {
                    autoDash.hasM = true;
                    pushAutoPreset();
                }
            })
    ];

    Promise.all(tasks).then(function () {
        console.log('[bc_feed] running (mode=' + (probe ? 'probe-30s' : 'live') + ')');
        if (!probe) {
            setTimeout(function () {
                autoDash.settled = true;
                pushAutoPreset();
            }, 4500);
        }
        if (probe) {
            setTimeout(function () {
                console.log('[bc_feed] --probe 30s complete');
                process.exit(0);
            }, 30000);
        }
    });
}

function decodeIndicator(v) {
    if (!v || typeof v !== 'object') return null;
    var norm = function (x) {
        if (x && typeof x === 'object') x = x.name || x.value;
        return (typeof x === 'string' && /^\s*\d+\s*$/.test(x)) ? Number(x) : x;
    };
    var CONTROL = {
        1: 'left', 3: 'left', 2: 'right', 4: 'right', 0: 'off', 8: 'hazard',
        TIPP_BLINKEN_LINKS_EIN: 'left', DAUER_BLINKEN_LINKS_EIN: 'left',
        TIPP_BLINKEN_RECHTS_EIN: 'right', DAUER_BLINKEN_RECHTS_EIN: 'right',
        BLINKEN_AUS: 'off', BEIDSEITIGES_BLINKEN_EIN: 'hazard'
    };
    var ACTIVE = {
        7: 'left', 9: 'left', 18: 'left', 20: 'left', 22: 'left',
        8: 'right', 10: 'right', 19: 'right', 21: 'right', 23: 'right', 0: 'off',
        DAUERBLINKEN_LINKS: 'left', TIPPBLINKEN_LINKS: 'left',
        FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 'left',
        FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 'left',
        DAUERBLINKEN_RECHTS: 'right', TIPPBLINKEN_RECHTS: 'right',
        FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 'right',
        FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 'right', BLINKEN_AUS: 'off'
    };
    var c = CONTROL[norm(v.controlIndicateDirection)];
    if (c === 'left' || c === 'right' || c === 'hazard') return c;
    var a = ACTIVE[norm(v.activeFunctionIndicateDirection)];
    if (a === 'left' || a === 'right' || a === 'off') return a;
    if (c === 'off') return 'off';
    return 'other';
}

/* Logical turn-signal tracker adapted from TCSF-MGU/app (turn-link.js).
 * Emits 0=off, 1=left, 2=right; latches hazard to suppress side camera until off. */
function createTurnSignalTracker(onChange, holdMs) {
    var source = null, hazardSource = null, cur = 0, offTimer = null;
    var hold = (typeof holdMs === 'number' && holdMs >= 0) ? holdMs : 1500;
    function emit(sig) {
        if (sig === cur) return;
        cur = sig;
        if (onChange) onChange(sig);
    }
    function clearOffTimer() {
        if (offTimer) { clearTimeout(offTimer); offTimer = null; }
    }
    function feed(field, value) {
        if (field !== 'StatusFunctionsIndicators' && field !== 'StatusFunctionsIndicators2') return;
        var dec = decodeIndicator(value);
        if (dec === null) {
            if (source === field) { clearOffTimer(); source = null; emit(0); }
            return;
        }
        if (dec === 'hazard') {
            clearOffTimer();
            hazardSource = field;
            source = null;
            emit(0);
            return;
        }
        if (hazardSource && !(hazardSource === field && dec === 'off')) return;
        if (hazardSource) { hazardSource = null; source = null; }
        if (source && field !== source) return;
        if (dec === 'left' || dec === 'right') {
            clearOffTimer();
            if (!source) source = field;
            emit(dec === 'left' ? 1 : 2);
            return;
        }
        if (cur !== 0 && !offTimer) {
            if (hold === 0) { source = null; emit(0); }
            else {
                offTimer = setTimeout(function () {
                    offTimer = null;
                    source = null;
                    emit(0);
                }, hold);
            }
        } else if (cur === 0) {
            source = null;
        }
    }
    return { feed: feed, current: function () { return cur; } };
}

/* Safe CameraProxy (clientAttach/clientDetach) + ICAM2Proxy (changeState/currentState)
 * + bimmerhub-cam34 ctl.sock controller.
 * On this HU_MGU schema, clientAttach/clientDetach live on CameraProxy (63369) while
 * changeState/currentState live on ICAM2Proxy (63370). Always yields to factory
 * reverse / 360 / parking views. */
function createCam34Controller(initialProxy, initialCamProxy) {
    var proxy = initialProxy || null;
    var camProxy = initialCamProxy || null;
    var icamState = null;
    var sock = null, hb = null, ready = false, published = false;
    var owned = false, activeView = 0, desiredView = 0;
    var cookie = null, attaching = false, detaching = false;

    function normVal(x) {
        return (x && typeof x === 'object') ? (x.name !== undefined ? x.name : x.value) : x;
    }
    function isIdle(st) {
        if (!st || typeof st !== 'object') return false;
        var a = normVal(st.application);
        if (a === 'DR_STANDBY' || a === 50 || a === '50' ||
            a === 'OFF' || a === 0 || a === '0' ||
            a === 'STANDBY' || a === 'NONE')
            return true;
        return false;
    }
    function callOn(p, method, args, timeoutMs) {
        if (!p) return Promise.reject(new Error('proxy unavailable for ' + method));
        try {
            var r = typeof p.callMethod === 'function'
                ? p.callMethod(method, args, timeoutMs || CALL_MS)
                : (typeof p[method] === 'function'
                    ? p[method](args)
                    : (typeof p.call === 'function' ? p.call(method, args) : Promise.reject(new Error('no callMethod'))));
            return Promise.resolve(r);
        } catch (e) {
            return Promise.reject(e);
        }
    }
    function sendIcam(appName, view, c) {
        if (!proxy || typeof c !== 'number') return;
        var args = {
            cookie: c >>> 0,
            desiredState: { application: appName, mode: 'MODE_MOSAIK', perspective: view }
        };
        callOn(proxy, 'changeState', args, 6500).then(function (res) {
            console.log('[bc_feed] cam34 changeState ' + appName + ' view=' + view + ' ok:', JSON.stringify(res));
        }, function (e) {
            console.log('[bc_feed] cam34 ICAM err:', e && e.message || e);
        });
    }
    function detachCookie(c, reason) {
        if (typeof c !== 'number' || detaching) return;
        var dp = camProxy || proxy;
        detaching = true;
        console.log('[bc_feed] cam34 clientDetach cookie=' + c + ' (' + reason + ')');
        callOn(dp, 'clientDetach', { cookie: c >>> 0 }, 4000).then(function () {
            detaching = false;
            console.log('[bc_feed] cam34 clientDetach ok');
        }, function (e) {
            detaching = false;
            console.log('[bc_feed] cam34 clientDetach err:', e && e.message || e);
        });
    }
    function camWakeActive() {
        /* bc_feed now merges CameraProxy clientAttach/clientDetach directly onto
         * ICAM2Proxy (63370), so it owns the full camera session lifecycle directly.
         * Only delegate to OAP cam_wake if explicitly requested via WOC_BC_CAM34_WAKE=0. */
        if (process.env.WOC_BC_CAM34_WAKE !== '0') return false;
        try {
            var txt = fs.readFileSync(CAMWAKE_STATUS, 'utf8').trim();
            if (!txt) return false;
            if (/^\S+\s+WARN\s+(CameraProxy|ICAM2Proxy)\s+unavailable\b/i.test(txt)) return false;
            if (/camAvail=false/i.test(txt)) return false;
            return true;
        } catch (e) {
            return false;
        }
    }
    function ensureAttachAndStart(view) {
        if (camWakeActive()) {
            /* OAP cam_wake owns CameraProxy/ICAM2Proxy; bc_feed only manages ctl.sock. */
            if (!sock || activeView !== view) {
                activeView = view;
                console.log('[bc_feed] cam34 ctl.sock delegated to cam_wake (view=' + view + ')');
                openSock(view);
            }
            return;
        }
        if (cookie !== null) {
            owned = true;
            activeView = view;
            openSock(view);
            console.log('[bc_feed] cam34 request DR_ACTIVE view=' + view + ' cookie=' + cookie);
            sendIcam('DR_ACTIVE', view, cookie);
            return;
        }
        if (attaching) return;
        var ap = camProxy || proxy;
        if (!ap) return;
        attaching = true;
        console.log('[bc_feed] cam34 clientAttach CLIENT_INDIRECT...');
        callOn(ap, 'clientAttach', { type: 'CLIENT_INDIRECT' }, 6000).then(function (r) {
            attaching = false;
            var c = (r && typeof r === 'object') ? r.cookie : r;
            if (typeof c !== 'number' || !isFinite(c) || Math.floor(c) !== c || c < 0 || c > 0xffffffff) {
                console.log('[bc_feed] cam34 clientAttach bad cookie:', JSON.stringify(r));
                return;
            }
            console.log('[bc_feed] cam34 clientAttach ok cookie=' + c);
            if (!desiredView || (icamState && !isIdle(icamState))) {
                detachCookie(c, !desiredView ? 'cancelled-during-attach' : 'not-idle-after-attach');
                return;
            }
            cookie = c;
            owned = true;
            activeView = desiredView;
            openSock(activeView);
            console.log('[bc_feed] cam34 request DR_ACTIVE view=' + activeView + ' cookie=' + cookie);
            sendIcam('DR_ACTIVE', activeView, cookie);
        }, function (e) {
            attaching = false;
            console.log('[bc_feed] cam34 clientAttach err:', e && e.message || e);
        });
    }
    function closeSock() {
        /* Video reception is now built directly into waze-on-cluster via
         * AvbSource(media_transport.avb_streaming.1); no external cam34 sock. */
        if (hb) { clearInterval(hb); hb = null; }
        ready = false; published = false; sock = null;
    }
    function openSock() {
        /* No-op: waze-on-cluster receives AVB stream 1 in-process. */
    }
    function stop(sendStandby) {
        var prevView = activeView;
        var wasOwned = owned;
        var prevCookie = cookie;
        desiredView = 0;
        owned = false;
        activeView = 0;
        cookie = null;
        closeSock();
        if (sendStandby && wasOwned && prevView && prevCookie !== null) {
            console.log('[bc_feed] cam34 standby view=' + prevView);
            sendIcam('DR_STANDBY', prevView, prevCookie);
            setTimeout(function () { detachCookie(prevCookie, 'stop'); }, 200);
        } else if (prevCookie !== null) {
            detachCookie(prevCookie, sendStandby ? 'stop' : 'yield');
        }
    }
    function hudSideCamEnabled() {
        try {
            var txt = fs.readFileSync('/var/opt/waze-on-cluster/map.state.conf', 'utf8');
            var m = /^\s*hud_side_cam\s*=\s*(\d+)/m.exec(txt);
            if (m) return m[1] !== '0';
        } catch (e) {}
        return true;
    }
    function onTurn(sig) {
        if (sig !== 1 && sig !== 2) {
            desiredView = 0;
            if (owned || sock || cookie !== null) stop(true);
            return;
        }
        if (!hudSideCamEnabled()) {
            desiredView = 0;
            if (owned || sock || cookie !== null) stop(true);
            return;
        }
        var view = sig === 1 ? 3 : 4;
        desiredView = view;
        if (camWakeActive()) {
            if (activeView === view && sock) return;
            ensureAttachAndStart(view);
            return;
        }
        if (owned && activeView === view && sock) return;
        if (!proxy) return;
        if (!owned && icamState && !isIdle(icamState)) {
            console.log('[bc_feed] cam34 skip: ICAM not idle');
            return;
        }
        ensureAttachAndStart(view);
    }
    function onState(st) {
        icamState = st;
        if (!owned || !st) return;
        var a = normVal(st.application);
        if (a !== 'DR_ACTIVE' && a !== 51 && a !== '51' &&
            a !== 'DR_STANDBY' && a !== 50 && a !== '50' &&
            a !== 'OFF' && a !== 0 && a !== '0') {
            console.log('[bc_feed] cam34 yield to OEM camera:', a);
            stop(false);
        }
    }
    return {
        attachProxy: function (p) { proxy = p; },
        attachCamProxy: function (p) { camProxy = p; },
        onTurn: onTurn,
        onState: onState,
        stop: stop
    };
}

if (require.main === module) {
    main();
} else {
    module.exports = {
        PAGES: PAGES,
        BC_BIT: BC_BIT,
        SHORT_PRESS_MAX_MS: SHORT_PRESS_MAX_MS,
        nextPage: nextPage,
        createStateMachine: createStateMachine,
        parseKombi: parseKombi,
        parseEnergy: parseEnergy,
        parseTpms: parseTpms,
        parseMedia: parseMedia,
        computeFesEnergy: computeFesEnergy,
        createCoverManager: createCoverManager,
        formatSharedFile: formatSharedFile,
        decodeIndicator: decodeIndicator,
        createTurnSignalTracker: createTurnSignalTracker
    };
}
