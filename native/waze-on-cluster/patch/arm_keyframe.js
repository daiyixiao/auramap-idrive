// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AuraMap contributors
'use strict';
/* Minimal zero-edit preload arming for CarPlay ForceKeyframe / ShowUI recovery
 * (libwocpatch.so, PR #403).
 *
 * Reads the GNU build-id and a 4-byte read-only anchor from /usr/bin/carplay
 * and writes a valid no-op wocplan 1 (stock === patched) plus carplay.env to
 * /run/woc-preload/. carplay.service's drop-in uses EnvironmentFile=- so a
 * missing or unreadable env file leaves carplay.service completely stock.
 * Node 8 compatible, zero external dependencies. */
var fs = require('fs');
var path = require('path');

var TARGET = process.env.WOC_CARPLAY || '/usr/bin/carplay';
var RUN_DIR = process.env.WOC_PRELOAD_DIR || '/run/woc-preload';
var LIB = process.env.WOC_PRELOAD_LIB || path.join(__dirname, 'libwocpatch.so');
var PASSWD = process.env.WOC_PASSWD || '/etc/passwd';

function paths() {
    return {
        dir: RUN_DIR,
        plan: path.join(RUN_DIR, 'carplay.plan'),
        result: path.join(RUN_DIR, 'carplay.result'),
        env: path.join(RUN_DIR, 'carplay.env')
    };
}

/* Parse ELF64 little-endian GNU build-id and first executable/readable PT_LOAD
 * 4-byte anchor. Returns { buildId, vaddrHex, bytesHex } or null. */
function readElfAnchor(filePath) {
    var fd;
    try {
        fd = fs.openSync(filePath, 'r');
        var eh = Buffer.alloc(64);
        if (fs.readSync(fd, eh, 0, 64, 0) !== 64) return null;
        if (eh[0] !== 0x7f || eh[1] !== 0x45 || eh[2] !== 0x4c || eh[3] !== 0x46) return null;
        if (eh[4] !== 2 || eh[5] !== 1) return null; /* ELF64 LE */
        var phoff = eh.readUInt32LE(32) + eh.readUInt32LE(36) * 0x100000000;
        var phentsize = eh.readUInt16LE(54);
        var phnum = eh.readUInt16LE(56);
        if (phentsize < 56 || phnum <= 0 || phnum > 128) return null;

        var phbuf = Buffer.alloc(phentsize * phnum);
        if (fs.readSync(fd, phbuf, 0, phbuf.length, phoff) !== phbuf.length) return null;

        var buildId = null;
        var anchor = null;
        for (var i = 0; i < phnum; i++) {
            var base = i * phentsize;
            var pType = phbuf.readUInt32LE(base);
            var pFlags = phbuf.readUInt32LE(base + 4);
            var pOffset = phbuf.readUInt32LE(base + 8) + phbuf.readUInt32LE(base + 12) * 0x100000000;
            var pVaddr = phbuf.readUInt32LE(base + 16) + phbuf.readUInt32LE(base + 20) * 0x100000000;
            var pFilesz = phbuf.readUInt32LE(base + 32) + phbuf.readUInt32LE(base + 36) * 0x100000000;

            if (pType === 4 && !buildId && pFilesz > 0 && pFilesz <= 65536) { /* PT_NOTE */
                var nb = Buffer.alloc(pFilesz);
                if (fs.readSync(fd, nb, 0, nb.length, pOffset) === nb.length) {
                    var pos = 0;
                    while (pos + 12 <= nb.length) {
                        var namesz = nb.readUInt32LE(pos);
                        var descsz = nb.readUInt32LE(pos + 4);
                        var ntype = nb.readUInt32LE(pos + 8);
                        pos += 12;
                        var nPad = (namesz + 3) & ~3;
                        var dPad = (descsz + 3) & ~3;
                        if (pos + nPad + dPad > nb.length) break;
                        if (ntype === 3 && namesz === 4 &&
                            nb.toString('ascii', pos, pos + 3) === 'GNU' &&
                            descsz >= 4 && descsz <= 32) {
                            buildId = nb.slice(pos + nPad, pos + nPad + descsz).toString('hex');
                            break;
                        }
                        pos += nPad + dPad;
                    }
                }
            } else if (pType === 1 && !anchor && (pFlags & 1) && pFilesz >= 4) { /* PT_LOAD RX */
                var ab = Buffer.alloc(4);
                if (fs.readSync(fd, ab, 0, 4, pOffset) === 4) {
                    anchor = { vaddrHex: pVaddr.toString(16), bytesHex: ab.toString('hex') };
                }
            }
        }
        if (!buildId || !anchor) return null;
        return { buildId: buildId, vaddrHex: anchor.vaddrHex, bytesHex: anchor.bytesHex };
    } catch (e) {
        return null;
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch (e) {}
    }
}

function writeAtomic(filePath, content, mode) {
    var tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, content, { mode: mode });
    fs.renameSync(tmp, filePath);
}

function arm(log) {
    var p = paths();
    try {
        if (!fs.existsSync(LIB)) {
            if (log) log('keyframe preload skipped: ' + LIB + ' missing');
            return false;
        }
        var info = readElfAnchor(TARGET);
        if (!info) {
            if (log) log('keyframe preload skipped: could not read build-id from ' + TARGET);
            return false;
        }
        if (!fs.existsSync(p.dir)) fs.mkdirSync(p.dir, 0o755);
        var planText = 'wocplan 1\nbuild-id ' + info.buildId + '\n' +
                       'edit verify ' + info.vaddrHex + ' ' + info.bytesHex + ' ' + info.bytesHex + '\n' +
                       'end 1\n';
        writeAtomic(p.plan, planText, 0o644);
        writeAtomic(p.result, '', 0o666);
        var envText = 'LD_PRELOAD=' + LIB + '\n' +
                      'WOC_PATCH_PLAN=' + p.plan + '\n' +
                      'WOC_PATCH_RESULT=' + p.result + '\n';
        writeAtomic(p.env, envText, 0o644);
        if (log) log('keyframe preload armed: build-id ' + info.buildId.slice(0, 12) + '...');
        return true;
    } catch (e) {
        if (log) log('keyframe preload arm failed: ' + e.message);
        return false;
    }
}

function disarm() {
    var p = paths();
    [p.env, p.plan, p.result].forEach(function (f) {
        try { fs.unlinkSync(f); } catch (e) {}
    });
}

module.exports = { arm: arm, disarm: disarm, readElfAnchor: readElfAnchor, paths: paths };
