// The road's speed limit, read from the car, for the overspeed rim.
//
// The instrument panel paints a speed-limit roundel. It is the fused verdict
// of the front camera and the built-in map, and it comes over SOME/IP as
// de.bmw.dass.TrafficSignRecognition (sid 13632, instance 1). Every other
// candidate refuses on this unit -- FASuS 46350 statusNextSpeedLimitRecognition,
// TrafficSignDisplayControl 13301 displaySpeedLimitAndNoPassingRestriction and
// SettingsDriverAssistanceFunctions 12373 all answer "Service unavailable" --
// while this one answers availability: true and broadcasts. So this is the
// only interface that carries the number the driver already sees, and it is
// what the rim must follow rather than anything typed in by hand.
//
// The payload (one event, TrafficSignRecognition):
//
//   presentClassLimitSpeed      enum, the interface's own table:
//                               1..28 -> 5..140 km/h in steps of 5,
//                               30 -> 150, 0 -> all restrictions lifted,
//                               29 -> Gong, 254 unavailable, 255 unfilled
//   presentWithdrawalLimitSpeed enum: 0 unavailable, 1 in force, 2 lifted,
//                               3 invalid
//   countryCodingTrafficSign    5 CHINA_SURE, 6 CHINA_UNSURE
//   unitOfMeasurementSpeedLimit 0 KM_S_H
//
// Nothing is ever written to the car: this subscribes and publishes what it
// read into /dev/shm/waze-on-cluster-limit, which the native tool polls once
// a second (limit_read_shared -> SpeedStore::set_limit). The tool keeps a
// limit until it is rewritten, so a writer that stops would leave a sign on
// the panel for a road the car has left; this clears its own file after
// SILENT_MS without an update.
//
// Run as root: /etc/vsomeip/0_0 is an empty deny, so root is granted every
// service. The feed only ever reads.
'use strict';

var fs = require('fs');
var someip = require('/usr/lib/someip.node');
var pmgSchema = require('./pmg_schema.js');

var IFACES = '/etc/oap/someip/someip-interfaces.json';
var TSR = 'de.bmw.dass.TrafficSignRecognition';
var TSR_INSTANCE = '1';
var TSR_EVENT = 'TrafficSignRecognition';
var OUT = '/dev/shm/waze-on-cluster-limit';
var FAS = 'de.bmw.infotainment.fasus.FASuS';
var FAS_INSTANCE = '1';
var FAS_LDM = 'displayDriverAssistenceSystemLongitudinalGuidance';
var FAS_MOD = 'displayDrivingAssistentSystemsMode';
var FAS_LAT = 'displayDriverAssistenceSystemLateralGuidance';
var ADAS_OUT = '/dev/shm/waze-on-cluster-adas';
var RETRY_MS = 5000;        /* the provider can still be coming up */
var SILENT_MS = 45000;      /* no event for this long: the limit is stale */
var CHECK_MS = 5000;

/* The interface's value table, verbatim: _5 = 1, _40 = 8, _140 = 28, _150 = 30. */
function classLimitKmh(c) {
    if (typeof c !== 'number' || !isFinite(c)) return 0;
    if (c >= 1 && c <= 28) return 5 + (c - 1) * 5;
    if (c === 30) return 150;
    return 0;               /* 0 lifted, 29 gong, 254 unavailable, 255 unfilled */
}

/* 0 means "no limit known", which is also what the tool reads out of a file
 * holding an out-of-range integer. */
function limitOf(v) {
    if (!v) return 0;
    var w = Number(v.presentWithdrawalLimitSpeed);
    if (w === 2) return 0;  /* the restriction was lifted */
    if (w !== 1) return 0;  /* 0 unavailable, 3 invalid, anything else */
    return classLimitKmh(Number(v.presentClassLimitSpeed));
}

/* A rename keeps the tool from reading a half-written number. /dev/shm is
 * world writable, so this needs no permission the unit does not have. */
function writeShared(kmh) {
    var tmp = OUT + '.tmp';
    try {
        fs.writeFileSync(tmp, String(kmh) + '\n', { mode: 0o644 });
        fs.renameSync(tmp, OUT);
    } catch (err) {
        /* the next event rewrites it */
    }
}

var catalog = null;
function loadCatalog() {
    if (!catalog) catalog = JSON.parse(fs.readFileSync(IFACES, 'utf8'));
    return catalog;
}

var proxy = null;
var connecting = false;
var lastKmh = null;
var lastAt = 0;

function publish(v, why) {
    var kmh = limitOf(v);
    lastAt = Date.now();
    if (kmh === lastKmh) return;
    lastKmh = kmh;
    writeShared(kmh);
    console.log('limit ' + (kmh ? kmh + ' km/h' : 'none') +
                ' (' + why + ': withdrawal=' + (v && v.presentWithdrawalLimitSpeed) +
                ' class=' + (v && v.presentClassLimitSpeed) +
                ' country=' + (v && v.countryCodingTrafficSign) + ')');
}

function attach() {
    if (connecting) return;
    connecting = true;
    proxy = null;
    Promise.resolve()
        .then(function () { return pmgSchema(loadCatalog(), TSR); })
        .then(function (schema) {
            return Promise.resolve(someip.buildProxy(schema, TSR_INSTANCE))
                .then(function (p) { return p.init().then(function () { return p; }); });
        })
        .then(function (p) {
            proxy = p;
            return p.subscribe({ name: TSR_EVENT, onReceive: function (v) { publish(v, 'event'); } });
        })
        .then(function () {
            connecting = false;
            console.log('subscribed to ' + TSR + '.' + TSR_EVENT);
        })
        .catch(function (err) {
            connecting = false;
            proxy = null;
            console.log('subscribe failed: ' + err + '; retrying in ' + RETRY_MS / 1000 + 's');
            setTimeout(attach, RETRY_MS);
        });
}

/* The tool holds whatever the file says, so a provider that goes quiet must
 * not leave its last sign up. Clearing also hands the rim back to the
 * guidance feed's own limit, which has a nav_active gate of its own. */
setInterval(function () {
    if (lastKmh && Date.now() - lastAt > SILENT_MS) {
        lastKmh = 0;
        writeShared(0);
        console.log('limit none (silent for ' + SILENT_MS / 1000 + 's)');
    }
    if (lastAdasKey && lastAdasMode !== 0 && Date.now() - lastAdasAt > SILENT_MS) {
        lastAdasMode = 0;
        lastAdasKey = 'mode=0\nactive=0\nset_kmh=0\ngap=0\nfas_mode=0\n';
        writeAdasShared(lastAdasKey);
        console.log('adas off (silent for ' + SILENT_MS / 1000 + 's)');
    }
}, CHECK_MS);

/* ---- FASuS ADAS / Cruise Control status -------------------------------- */
var fasProxy = null;
var fasConnecting = false;
var fasLdm = null;
var fasMod = null;
var fasLat = null;
var lastAdasKey = '';
var lastAdasMode = 0;
var lastAdasAt = 0;

function writeAdasShared(body) {
    var tmp = ADAS_OUT + '.tmp';
    try {
        fs.writeFileSync(tmp, body, { mode: 0o644 });
        fs.renameSync(tmp, ADAS_OUT);
    } catch (err) {}
}

function decodeRequestSpeed(raw) {
    var n = Number(raw);
    if (!isFinite(n) || n <= 0 || n >= 4095) return 0;
    var kmh = Math.round((n * 5) / 256);
    return (kmh >= 1 && kmh <= 250) ? kmh : 0;
}

function parseFasMode(mod) {
    if (!mod) return 0;
    var curs = String(mod.dispFasModCurs !== undefined ? mod.dispFasModCurs : '').toUpperCase();
    if (curs === 'MODUS_1' || curs === '1') return 1;
    if (curs === 'MODUS_2' || curs === '2') return 2;
    if (curs === 'MODUS_3' || curs === '3') return 3;
    return 0;
}

function isLatActive(lat, mod) {
    if (lat) {
        var vals = Object.keys(lat).map(function (k) { return String(lat[k]).toUpperCase(); });
        for (var i = 0; i < vals.length; i++) {
            var v = vals[i];
            if (v.indexOf('AKTIV') >= 0 || v.indexOf('ACTIVE') >= 0 || v.indexOf('BEREIT') >= 0 ||
                v.indexOf('STANDBY') >= 0 || v === '1' || v === '2' || v === '3')
                return true;
        }
    }
    if (mod) {
        var keys = Object.keys(mod);
        for (var j = 0; j < keys.length; j++) {
            var kl = keys[j].toLowerCase();
            if (kl.indexOf('lka') >= 0 || kl.indexOf('hca') >= 0 || kl.indexOf('steer') >= 0 ||
                kl.indexOf('lat') >= 0 || kl.indexOf('qmf') >= 0) {
                var mv = String(mod[keys[j]]).toUpperCase();
                if (mv !== '0' && mv !== 'OFF' && mv !== 'KEINE_ANZEIGE' && mv !== 'FALSE')
                    return true;
            }
        }
    }
    return false;
}

function publishAdas() {
    lastAdasAt = Date.now();
    var ldm = fasLdm || {};
    var mod = fasMod || {};
    var lat = fasLat || null;
    var fn = String(ldm.activeFunctionDriverAssistenceSystemLDM || '').toUpperCase();
    var xcc = Number(ldm.displayXCC || 0);
    var sld = Number(ldm.displaySLD || 0);
    var gap = Number(ldm.displayGapChoice || 0);
    if (!isFinite(gap) || gap < 0) gap = 0;
    else if (gap > 4 && gap <= 8) gap = gap - 4;
    else if (gap > 8) gap = 4;
    var reqDisp = Number(ldm.displayRequestSpeed || 0);
    var setKmh = reqDisp >= 6 ? decodeRequestSpeed(ldm.valueRequestSpeed) : 0;
    var fasMode = parseFasMode(mod);
    var latOn = isLatActive(lat, mod);

    var active = (fn.indexOf('AKTIV') >= 0 && fn !== 'KEINE_AKTIV') ? 1 : 0;
    var mode = 0;
    if (fn === 'SLD_AKTIV' || sld > 0) {
        mode = 1;           /* LIM */
    } else if (fn === 'HDC_AKTIV') {
        mode = 4;           /* HDC */
    } else if (fn === 'XCC_AKTIV' || xcc > 0 || fasMode > 0 || latOn) {
        /* MODUS_3 = Lane Keeping / Assisted Driving (mode 3), MODUS_2 = ACC (mode 2) */
        if (latOn || fasMode === 3) mode = 3;
        else if (fasMode === 2) mode = 2;
        else mode = (fasMode === 1 && Number(mod.dispFasMod3 || 0) === 0) ? 3 : 2;
    }

    var body = 'mode=' + mode + '\nactive=' + active + '\nset_kmh=' + setKmh +
               '\ngap=' + gap + '\nfas_mode=' + fasMode + '\n';
    if (body === lastAdasKey) return;
    lastAdasKey = body;
    lastAdasMode = mode;
    writeAdasShared(body);
    console.log('adas mode=' + mode + ' active=' + active + ' set=' + setKmh +
                ' gap=' + gap + ' fas=' + fasMode + ' lat=' + (latOn ? 1 : 0) +
                ' (' + fn + ') mod=' + JSON.stringify(mod));
}

function attachFas() {
    if (fasConnecting) return;
    fasConnecting = true;
    fasProxy = null;
    Promise.resolve()
        .then(function () { return pmgSchema(loadCatalog(), FAS); })
        .then(function (schema) {
            return Promise.resolve(someip.buildProxy(schema, FAS_INSTANCE))
                .then(function (p) { return p.init().then(function () { return { p: p, schema: schema }; }); });
        })
        .then(function (res) {
            var p = res.p;
            fasProxy = p;
            var subs = [
                p.subscribe({ name: FAS_LDM, onReceive: function (v) { fasLdm = v; publishAdas(); } }),
                p.subscribe({ name: FAS_MOD, onReceive: function (v) { fasMod = v; publishAdas(); } })
            ];
            var evs = (res.schema && res.schema.events) ? Object.keys(res.schema.events) : [];
            if (evs.indexOf(FAS_LAT) >= 0) {
                subs.push(p.subscribe({ name: FAS_LAT, onReceive: function (v) { fasLat = v; publishAdas(); } }));
            }
            return Promise.all(subs);
        })
        .then(function () {
            fasConnecting = false;
            console.log('subscribed to ' + FAS + ' (ADAS/Cruise)');
        })
        .catch(function (err) {
            fasConnecting = false;
            fasProxy = null;
            console.log('FASuS subscribe failed: ' + err + '; retrying in ' + RETRY_MS / 1000 + 's');
            setTimeout(attachFas, RETRY_MS);
        });
}

attach();
attachFas();
