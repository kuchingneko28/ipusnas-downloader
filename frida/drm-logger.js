/*
 * iPusnas 2.1.6 — native DRM bridge tracer / local-check bypass.
 *
 * The 2.1.6 libdrm-bridge.so (13,352 bytes, BuildID 6d414630…) differs from the
 * 2.1.4 build: the JNI class moved to com.aksaramaya.core.utils and the exported
 * symbols are now
 *
 *   Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f1..f6
 *
 * f6 (decryptInMemory) performs its integrity checks *inside the native
 * function*, before calling libdrm.so's F006. They are local (non-exported)
 * calls, so replacing DeviceIntegrityNative.probe on the Java side does not
 * stop them:
 *
 *   file+0x1744  /proc/self/status -> "TracerPid"           (debugger)
 *   file+0x1830  /proc/self/maps   -> "gum-", "frida", …    (hook)
 *   file+0x197c  /system/xbin/su, /system/bin/su, /sbin/su  (root)
 *   file+0x1aa4  DeviceIntegrityNative.isAdbEnabled()       (adb)
 *
 * Any non-null result -> reportBreach + NewStringUTF(""). The caller then does
 * `new JSONObject("")`, which is exactly the "End of input at character 0 of"
 * dialog. This script replaces the four checks with no-ops so f6 reaches F006.
 * Bridge inputs/outputs are verbose-only; `[drm-capture]` is always emitted.
 *
 * Deliberately native-only: hooking the Java native methods with Frida on
 * Android 17 trips the ART GC verifier ("klass pointer for obj … found to be
 * 0") after ~15 s.
 *
 * Load after ipusnas-unpin.js (spawn-only):
 *   frida -U -f mam.reader.ipusnas \
 *     -l frida/ipusnas-unpin.js \
 *     -l frida/drm-logger.js
 */

'use strict';

/* IIFE: the frida CLI concatenates multiple -l scripts into one scope. */
(function () {

const TAG = '[drm]';
const BRIDGE = 'libdrm-bridge.so';

/* 2.1.6 (versionCode 210000027) offsets, verified with llvm-objdump. */
const CHECK_OFFSETS = [0x1744, 0x1830, 0x197c, 0x1aa4];

/* JNINativeInterface table indices. */
const JNI_GET_STRING_UTF_CHARS = 169;
const JNI_RELEASE_STRING_UTF_CHARS = 170;
const JNI_GET_ARRAY_LENGTH = 171;
const JNI_GET_BYTE_ARRAY_ELEMENTS = 184;
const JNI_RELEASE_BYTE_ARRAY_ELEMENTS = 192;

let installed = false;
const VERBOSE = !!(typeof globalThis !== 'undefined' && globalThis.IPUSNAS_VERBOSE);

function log() {
    console.log.apply(console, [TAG].concat(Array.prototype.slice.call(arguments)));
}

function debug() {
    if (VERBOSE) log.apply(null, arguments);
}

function shortName(exportName) {
    return exportName.slice(exportName.lastIndexOf('_') + 1);
}

function preview(value, max) {
    max = max || 220;
    if (value === null || value === undefined) return String(value);
    if (value instanceof Uint8Array) {
        const hex = Array.prototype.map.call(value, function (b) {
            return ('0' + b.toString(16)).slice(-2);
        }).join('');
        return '<bytes ' + value.length + '> ' + hex.slice(0, max) + (hex.length > max ? '…' : '');
    }
    const text = String(value);
    return text.length > max ? text.slice(0, max) + '…(' + text.length + ' chars)' : text;
}

function envFunction(env, index, returnType, argumentTypes) {
    const table = env.readPointer();
    const address = table.add(index * Process.pointerSize).readPointer();
    return new NativeFunction(address, returnType, argumentTypes);
}

function readJString(env, handle) {
    if (handle.isNull()) return null;
    const get = envFunction(env, JNI_GET_STRING_UTF_CHARS, 'pointer',
        ['pointer', 'pointer', 'pointer']);
    const release = envFunction(env, JNI_RELEASE_STRING_UTF_CHARS, 'void',
        ['pointer', 'pointer', 'pointer']);
    const chars = get(env, handle, ptr(0));
    if (chars.isNull()) return null;
    const text = chars.readUtf8String();
    release(env, handle, chars);
    return text;
}

function readJByteArray(env, handle) {
    if (handle.isNull()) return null;
    const length = envFunction(env, JNI_GET_ARRAY_LENGTH, 'int',
        ['pointer', 'pointer'])(env, handle);
    const get = envFunction(env, JNI_GET_BYTE_ARRAY_ELEMENTS, 'pointer',
        ['pointer', 'pointer', 'pointer']);
    const release = envFunction(env, JNI_RELEASE_BYTE_ARRAY_ELEMENTS, 'void',
        ['pointer', 'pointer', 'pointer', 'int']);
    const data = get(env, handle, ptr(0));
    if (data.isNull()) return null;
    const bytes = new Uint8Array(data.readByteArray(length));
    release(env, handle, data, 0);
    return bytes;
}

function patchChecks(mod) {
    let patched = 0;
    CHECK_OFFSETS.forEach(function (offset) {
        try {
            Interceptor.replace(mod.base.add(offset), new NativeCallback(function () {
                return 0;
            }, 'pointer', []));
            patched += 1;
            debug('patched local check offset=0x' + offset.toString(16));
        } catch (e) {
            log('failed to patch local check offset=0x' + offset.toString(16), 'error=' + e.message);
        }
    });
    log('local integrity checks patched count=' + patched);
}

function hookExport(mod, name, isByteArray) {
    const address = mod.findExportByName(name);
    const short = shortName(name);
    if (address === null) {
        log('missing export name=' + short);
        return;
    }
    Interceptor.attach(address, {
        onEnter: function (args) {
            this.env = args[0];
            this.payload = readJString(args[0], args[2]);
            this.token = readJString(args[0], args[3]);
            debug(short + ' in payload=' + preview(this.payload, 120) + ' token=' + preview(this.token, 80));
        },
        onLeave: function (retval) {
            let value;
            try {
                value = isByteArray
                    ? readJByteArray(this.env, retval)
                    : readJString(this.env, retval);
            } catch (e) {
                value = '<read failed: ' + e.message + '>';
            }

            if (short === 'f6') {
                const payloadLength = this.payload ? this.payload.length : 0;
                const resultLength = typeof value === 'string' ? value.length : (value ? value.length : 0);
                log('decryptInMemory payload=' + payloadLength + ' result=' + resultLength);
                // Machine-readable line consumed by the TypeScript `capture`
                // command. Safe to log: this is the already-encrypted PP2
                // payload and the device attestation token the app used.
                if (this.payload && this.token) {
                    console.log('[drm-capture] ' + JSON.stringify({
                        payload: this.payload,
                        token: this.token,
                    }));
                }
            } else {
                debug(short + ' out=' + preview(value, 160));
            }
        },
    });
    debug('hooked ' + short);
}

function install() {
    if (installed) return true;
    const mod = Process.findModuleByName(BRIDGE);
    if (mod === null) return false;
    installed = true;
    patchChecks(mod);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f1', false);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f2', false);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f3', false);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f4', true);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f5', false);
    hookExport(mod, 'Java_com_aksaramaya_core_utils_DrmNative_00024NativeBridge_f6', false);
    log('bridge hooks installed');
    return true;
}

if (!install()) {
    const timer = setInterval(function () {
        if (install()) clearInterval(timer);
    }, 100);
}

})();
