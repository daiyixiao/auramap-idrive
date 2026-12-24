'use strict';
/**
 * cam_wake - wakes ICAM2 side view (3=left, 4=right) using this OAP app's
 * manifest-granted CameraProxy (clientAttach/clientDetach) + ICAM2Proxy
 * (currentState/changeState), mirroring TCSF-MGU/app and oap_drive_recorder.
 *
 * Reads turn_sig=0|1|2 from /dev/shm/waze-on-cluster-bc (written by bc_feed)
 * so no extra Light subscription is needed. Always uses CLIENT_INDIRECT and
 * immediately yields/detaches when factory reverse / 360 / parking views take
 * over. Also writes a tiny status line to /dev/shm/waze-on-cluster-camwake so
 * diagnostics can verify attach/changeState results directly.
 */
const fs = require('fs');

const CAM_IFACE = 'de.bmw.infotainment.video.cameraproxy.CameraProxy';
const ICAM_IFACE = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
const INSTANCE = '1';
const BC_PATH = '/dev/shm/waze-on-cluster-bc';
const STATUS_PATH = '/dev/shm/waze-on-cluster-camwake';
const POLL_MS = 150;
const RETRY_MS = 1000;

function normVal(x) {
    return (x && typeof x === 'object') ? (x.name !== undefined ? x.name : x.value) : x;
}

function isIdle(st) {
    if (!st || typeof st !== 'object') return false;
    const a = normVal(st.application);
    const m = normVal(st.mode);
    if (a === 'DR_STANDBY' || a === 50 || a === '50') return true;
    if ((a === 'OFF' || a === 0 || a === '0') &&
        (m === 'MODE_MOSAIK' || m === 50 || m === 'AUTOMATIC_CAMERA' || m === 0 || m === 'BIRDSEYE_VIEW' || m === 3)) {
        return true;
    }
    return false;
}

function readTurnSig() {
    try {
        const txt = fs.readFileSync(BC_PATH, 'utf8');
        const m = /^turn_sig=(\d+)/m.exec(txt);
        return m ? parseInt(m[1], 10) : 0;
    } catch (_) {
        return 0;
    }
}

function writeStatus(msg) {
    try {
        fs.writeFileSync(STATUS_PATH, `${new Date().toISOString()} ${msg}\n`, { mode: 0o644 });
    } catch (_) {}
}

function callProxy(p, method, args, timeoutMs) {
    if (!p) return Promise.reject(new Error(`proxy unavailable for ${method}`));
    if (typeof p.callMethod === 'function') return Promise.resolve(p.callMethod(method, args, timeoutMs));
    if (typeof p[method] === 'function') return Promise.resolve(p[method](args));
    return Promise.reject(new Error(`no callMethod for ${method}`));
}

function watch(someipBuilders, log, opts) {
    const isEnabled = (opts && typeof opts.isEnabled === 'function') ? opts.isEnabled : () => true;
    let camProxy = null;
    let icamProxy = null;
    let camAvail = false;
    let icamAvail = false;
    let icamState = null;
    let cookie = null;
    let attaching = false;
    let detaching = false;
    let owned = false;
    let activeView = 0;
    let desiredView = 0;
    let lastSig = 0;
    let nextRetryAt = 0;
    let lastWarnKey = '';
    let stopped = false;
    let timer = null;

    const info = (m) => { if (log && log.info) log.info(`cam_wake: ${m}`); writeStatus(m); };
    const warn = (m) => { if (log && log.warn) log.warn(`cam_wake: ${m}`); writeStatus(`WARN ${m}`); };

    function sendIcam(appName, view, c) {
        if (!icamProxy || !icamAvail || typeof c !== 'number') return;
        const args = {
            cookie: c >>> 0,
            desiredState: { application: appName, mode: 'MODE_MOSAIK', perspective: view },
        };
        callProxy(icamProxy, 'changeState', args, 6500).then(
            (res) => info(`changeState ${appName} view=${view} cookie=${c} ok res=${JSON.stringify(res)}`),
            (e) => warn(`changeState ${appName} err: ${e && e.message || e}`)
        );
    }

    function detachCookie(c, reason) {
        if (typeof c !== 'number' || detaching || !camProxy) return;
        detaching = true;
        callProxy(camProxy, 'clientDetach', { cookie: c >>> 0 }, 4000).then(
            () => { detaching = false; info(`clientDetach ok (${reason})`); },
            (e) => { detaching = false; warn(`clientDetach err (${reason}): ${e && e.message || e}`); }
        );
    }

    function stopSession(sendStandby, reason) {
        const prevView = activeView;
        const wasOwned = owned;
        const prevCookie = cookie;
        desiredView = 0;
        owned = false;
        activeView = 0;
        cookie = null;
        if (sendStandby && wasOwned && prevView && prevCookie !== null) {
            sendIcam('DR_STANDBY', prevView, prevCookie);
            setTimeout(() => detachCookie(prevCookie, reason), 200);
        } else if (prevCookie !== null) {
            detachCookie(prevCookie, reason);
        }
    }

    function ensureStart(view) {
        if (stopped || !camAvail || !icamAvail) return;
        if (cookie !== null) {
            owned = true;
            activeView = view;
            sendIcam('DR_ACTIVE', view, cookie);
            return;
        }
        if (attaching) return;
        attaching = true;
        info(`clientAttach CLIENT_INDIRECT for view=${view}`);
        callProxy(camProxy, 'clientAttach', { type: 'CLIENT_INDIRECT' }, 6000).then(
            (r) => {
                attaching = false;
                const c = (r && typeof r === 'object') ? r.cookie : r;
                if (typeof c !== 'number' || !isFinite(c) || Math.floor(c) !== c || c < 0 || c > 0xffffffff) {
                    warn(`clientAttach bad cookie: ${JSON.stringify(r)}`);
                    return;
                }
                if (stopped || !desiredView || (icamState && !isIdle(icamState))) {
                    detachCookie(c, stopped ? 'shutdown' : (!desiredView ? 'cancelled' : 'not-idle'));
                    return;
                }
                cookie = c;
                owned = true;
                activeView = desiredView;
                info(`clientAttach ok cookie=${c}`);
                sendIcam('DR_ACTIVE', activeView, cookie);
            },
            (e) => {
                attaching = false;
                warn(`clientAttach err: ${e && e.message || e}`);
            }
        );
    }

    function onState(st) {
        icamState = st;
        if (!owned || !st) return;
        const a = normVal(st.application);
        if (a !== 'DR_ACTIVE' && a !== 51 && a !== '51' &&
            a !== 'DR_STANDBY' && a !== 50 && a !== '50' &&
            a !== 'OFF' && a !== 0 && a !== '0') {
            warn(`yield to OEM camera: ${a}`);
            stopSession(false, `yield:${a}`);
        }
    }

    function warnOnce(key, msg) {
        if (lastWarnKey !== key) {
            lastWarnKey = key;
            warn(msg);
        }
    }

    function tick() {
        if (stopped) return;
        const enabled = isEnabled();
        if (!enabled) {
            lastSig = 0;
            lastWarnKey = '';
            if (owned || cookie !== null || desiredView) stopSession(true, 'disabled');
            return;
        }
        const sig = readTurnSig();
        const changed = sig !== lastSig;
        lastSig = sig;
        if (sig !== 1 && sig !== 2) {
            nextRetryAt = 0;
            lastWarnKey = '';
            if (owned || cookie !== null || desiredView) stopSession(true, 'turn-off');
            return;
        }
        const view = sig === 1 ? 3 : 4;
        desiredView = view;
        if (owned && activeView === view) {
            lastWarnKey = '';
            return;
        }
        if (attaching) return;
        const now = Date.now();
        if (!changed && now < nextRetryAt) return;
        if (!camAvail || !icamAvail) {
            nextRetryAt = now + RETRY_MS;
            warnOnce(`unavail:${view}:${camAvail}:${icamAvail}`, `skip view=${view}: camAvail=${camAvail} icamAvail=${icamAvail}`);
            return;
        }
        if (!owned && icamState && !isIdle(icamState)) {
            nextRetryAt = now + RETRY_MS;
            warnOnce(`busy:${view}`, `skip view=${view}: ICAM not idle (${JSON.stringify(icamState)})`);
            return;
        }
        lastWarnKey = '';
        nextRetryAt = now + RETRY_MS;
        ensureStart(view);
    }

    // Initialize CameraProxy
    Promise.resolve()
        .then(() => someipBuilders.buildTypedProxy(CAM_IFACE, INSTANCE))
        .then((p) => { camProxy = p; return p.init(); })
        .then(() => camProxy.waitUntilAvailable())
        .then(() => { camAvail = true; info(`CameraProxy available (icamAvail=${icamAvail})`); })
        .catch((e) => warn(`CameraProxy unavailable: ${e && e.message || e}`));

    // Initialize ICAM2Proxy
    Promise.resolve()
        .then(() => someipBuilders.buildTypedProxy(ICAM_IFACE, INSTANCE))
        .then((p) => { icamProxy = p; return p.init(); })
        .then(() => icamProxy.waitUntilAvailable())
        .then(() => {
            icamAvail = true;
            info(`ICAM2Proxy available (camAvail=${camAvail})`);
            if (icamProxy.currentState && typeof icamProxy.currentState.subscribe === 'function') {
                return icamProxy.currentState.subscribe(onState);
            }
            return undefined;
        })
        .then(() => (icamProxy.currentState && typeof icamProxy.currentState.getValue === 'function')
            ? icamProxy.currentState.getValue().then(onState, () => {})
            : undefined)
        .catch((e) => warn(`ICAM2Proxy unavailable: ${e && e.message || e}`));

    writeStatus('started');
    timer = setInterval(tick, POLL_MS);

    return {
        stop() {
            stopped = true;
            if (timer) clearInterval(timer);
            timer = null;
            if (owned || cookie !== null) stopSession(true, 'shutdown');
        },
    };
}

module.exports = { watch, isIdle, readTurnSig, CAM_IFACE, ICAM_IFACE };
