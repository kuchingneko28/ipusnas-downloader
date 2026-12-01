/*
 * iPusnas (mam.reader.ipusnas) 2.1.x — runtime unpinning + verbose logging.
 *
 * Why runtime instead of repacking: 2.1.6 enforces Play Integrity "Standard"
 * attestation (requestHash bound to "POST\n/trust/api/attest\n") and checks the
 * APK signature. A re-signed APK produces a failing app-integrity verdict, so
 * the Play-signed APK must stay untouched. Hooking a rooted, unmodified install
 * keeps that verdict valid while removing TLS pinning in-process.
 *
 * Layers neutralised (2.1.6):
 *   1. okhttp3.CertificatePinner.check / check$okhttp
 *      (RetrofitHelper pins backend-ipusnas.perpusnas.go.id 3 times)
 *   2. com.aksaramaya.core.utils.NativePinning.verify
 *      (network interceptor `iz` re-checks pins in libdrm-bridge.so)
 *   3. libdrm-bridge.so watchdog thread
 *      JNI_OnLoad spawns a thread that loops over ptrace / /proc/self/maps
 *      ("gum-") / root checks and then reports + SIGKILLs the process. We block
 *      the thread at pthread_create and neutralise report/kill/exit paths.
 *   4. com.aksaramaya.core.utils.DeviceIntegrityNative.probe
 *      (native bitmask: 1=debugger 2=hook 4=root 8=adb)
 *   5. mam.reader.ilibrary.security.SecurityReporter.reportBreach / b
 *
 * Trust: the HTTP Toolkit CA must be trusted by the app (system CA store on a
 * rooted device, or patched network_security_config). This script does not
 * weaken TLS verification; it only removes pinning.
 *
 * IMPORTANT: spawn the app (frida -f), do not attach to a running instance.
 * OkHttp builds and caches its client on first use, so hooks must be in place
 * before app code runs.
 *
 * Request/pinning details are verbose-only. Set globalThis.IPUSNAS_VERBOSE
 * (the CLI does this for `--verbose`).
 *
 * Usage (frida-server running as root on the device):
 *   frida -U -f mam.reader.ipusnas -l frida/ipusnas-unpin.js
 */

'use strict';

const TAG = '[ipusnas-unpin]';
const DRM_LIB = 'libdrm-bridge.so';

function log() {
    console.log.apply(console, [TAG].concat(Array.prototype.slice.call(arguments)));
}

const VERBOSE = !!(typeof globalThis !== 'undefined' && globalThis.IPUSNAS_VERBOSE);

function debug() {
    if (VERBOSE) log.apply(null, arguments);
}

/*
 * When spawning from the frida Python bindings, scripts load while the app is
 * still paused and the ART runtime is not up yet, so the global `Java` object
 * does not exist. Poll until it does; the native hooks above must still be
 * installed before the process is resumed.
 */
function whenJavaReady(fn) {
    if (typeof Java !== 'undefined' && Java.available) {
        fn();
        return;
    }
    const timer = setInterval(function () {
        if (typeof Java !== 'undefined' && Java.available) {
            clearInterval(timer);
            fn();
        }
    }, 20);
}

function findExport(name) {
    try {
        if (typeof Module.findGlobalExportByName === 'function') {
            const addr = Module.findGlobalExportByName(name);
            if (addr !== null) return addr;
        }
    } catch (e) {}
    for (const moduleName of ['libc.so', 'libc.so.6', null]) {
        try {
            const addr = Module.findExportByName(moduleName, name);
            if (addr !== null) return addr;
        } catch (e) {}
    }
    return null;
}

function inDrmBridge(addr) {
    const mod = Process.findModuleByName(DRM_LIB);
    return mod !== null &&
        addr.compare(mod.base) >= 0 &&
        addr.compare(mod.base.add(mod.size)) < 0;
}

/*
 * Interceptor.attach cannot prevent a call, only observe it. The watchdog
 * thread actually starts, so pthread_create must be replaced outright.
 */
function blockWatchdogThread() {
    const addr = findExport('pthread_create');
    if (addr === null) {
        log('pthread_create not found');
        return;
    }
    const original = new NativeFunction(addr, 'int',
        ['pointer', 'pointer', 'pointer', 'pointer']);
    Interceptor.replace(addr, new NativeCallback(function (thread, attr, startRoutine, arg) {
        if (inDrmBridge(startRoutine)) {
            log('blocked libdrm-bridge watchdog thread');
            return 0; // pretend success, routine never runs
        }
        return original(thread, attr, startRoutine, arg);
    }, 'int', ['pointer', 'pointer', 'pointer', 'pointer']));
}

/* Same story for kill(): faking the return value after the signal is useless. */
function blockSelfKill() {
    const addr = findExport('kill');
    if (addr === null) return;
    const original = new NativeFunction(addr, 'int', ['int', 'int']);
    Interceptor.replace(addr, new NativeCallback(function (pid, signal) {
        if (pid === Process.id && signal === 9) {
            log('blocked SIGKILL to self');
            return 0;
        }
        return original(pid, signal);
    }, 'int', ['int', 'int']));
}

/*
 * The watchdog's report path sometimes escalates past kill() to exit/abort/
 * tgkill. Block all self-termination so a rejected probe cannot take the
 * process down mid-attestation.
 */
function blockSelfTermination() {
    const tgkillAddr = findExport('tgkill');
    if (tgkillAddr !== null) {
        const original = new NativeFunction(tgkillAddr, 'int', ['int', 'int', 'int']);
        Interceptor.replace(tgkillAddr, new NativeCallback(function (tgid, tid, signal) {
            if (tgid === Process.id && signal === 9) {
                log('blocked tgkill to self');
                return 0;
            }
            return original(tgid, tid, signal);
        }, 'int', ['int', 'int', 'int']));
    }

    const pthreadKillAddr = findExport('pthread_kill');
    if (pthreadKillAddr !== null) {
        const original = new NativeFunction(pthreadKillAddr, 'int', ['pointer', 'int']);
        Interceptor.replace(pthreadKillAddr, new NativeCallback(function (thread, signal) {
            if (signal === 9) {
                log('blocked pthread_kill(SIGKILL)');
                return 0;
            }
            return original(thread, signal);
        }, 'int', ['pointer', 'int']));
    }

    ['exit', '_exit'].forEach(function (name) {
        const addr = findExport(name);
        if (addr === null) return;
        Interceptor.replace(addr, new NativeCallback(function (code) {
            log('blocked ' + name + ' code=' + code);
        }, 'void', ['int']));
    });

    const abortAddr = findExport('abort');
    if (abortAddr !== null) {
        Interceptor.replace(abortAddr, new NativeCallback(function () {
            log('blocked abort()');
        }, 'void', []));
    }
}

/*
 * The report thunk at libdrm-bridge.so+0x1540 is JNI: FindClass +
 * CallStaticVoidMethod. It is called by the watchdog and by DRM bridge
 * f4/f6 on failure. Replacing it prevents both the report and the
 * ClassNotFoundException crash when called from a native thread.
 */
function suppressNativeReport() {
    const mod = Process.findModuleByName(DRM_LIB);
    if (mod === null) return false;
    try {
        const reportFn = mod.base.add(0x1540);
        Interceptor.replace(reportFn, new NativeCallback(function () {
            log('native reportBreach suppressed');
            return 0;
        }, 'int', ['pointer']));
        log('native report thunk suppressed');
    } catch (e) {
        log('report thunk hook failed:', e.message);
    }
    return true;
}

function hookAllOverloads(clazz, methodName, factory) {
    let hooked = 0;
    try {
        const method = clazz[methodName];
        if (!method) {
            log('method not found:', methodName);
            return 0;
        }
        method.overloads.forEach(function (overload) {
            const original = overload;
            try {
                overload.implementation = factory(original);
                hooked++;
            } catch (e) {
                log('skip', methodName, overload, e.message);
            }
        });
    } catch (e) {
        log('cannot hook', methodName, e.message);
    }
    return hooked;
}

function useClass(name) {
    try {
        return Java.use(name);
    } catch (e) {
        log('class not found:', name, e.message);
        return null;
    }
}

// Native hooks first, before any Java class load can dlopen libdrm-bridge.so.
blockWatchdogThread();
blockSelfKill();
blockSelfTermination();

whenJavaReady(function () {
Java.perform(function () {
    log('loaded');

    // ---- 1. OkHttp CertificatePinner -------------------------------------
    const CertificatePinner = useClass('okhttp3.CertificatePinner');
    if (CertificatePinner) {
        hookAllOverloads(CertificatePinner, 'check', function () {
            return function (host) {
                debug('cert pinner bypass host=' + host);
            };
        });
        hookAllOverloads(CertificatePinner, 'check$okhttp', function () {
            return function (host) {
                debug('cert pinner bypass host=' + host);
            };
        });
    }

    // ---- 2. Native pinning (iz interceptor -> libdrm-bridge.so) ----------
    const NativePinning = useClass('com.aksaramaya.core.utils.NativePinning');
    if (NativePinning) {
        NativePinning.verify.implementation = function (pin) {
            debug('native pinning bypass pin=' + pin);
            return true;
        };
    }

    // ---- 3. Native integrity probe ---------------------------------------
    const DeviceIntegrityNative = useClass('com.aksaramaya.core.utils.DeviceIntegrityNative');
    if (DeviceIntegrityNative) {
        DeviceIntegrityNative.probe.implementation = function () {
            debug('integrity probe masked');
            return 0;
        };
        hookAllOverloads(DeviceIntegrityNative, 'isAdbEnabled', function () {
            return function () { return 0; };
        });
        hookAllOverloads(DeviceIntegrityNative, 'isDebugBuild', function () {
            return function () { return 0; };
        });
    }

    // ---- 4. Breach reporting ---------------------------------------------
    const SecurityReporter = useClass('mam.reader.ilibrary.security.SecurityReporter');
    if (SecurityReporter) {
        hookAllOverloads(SecurityReporter, 'reportBreach', function () {
            return function (reason) {
                debug('reportBreach suppressed reason=' + reason);
            };
        });
        hookAllOverloads(SecurityReporter, 'b', function () {
            return function (reason) {
                log('integrity report suppressed:', reason);
            };
        });
    }

    // ---- 5. Request logging ----------------------------------------------
    const OkHttpClient = useClass('okhttp3.OkHttpClient');
    if (OkHttpClient) {
        hookAllOverloads(OkHttpClient, 'newCall', function (original) {
            return function (request) {
                try {
                    debug('request method=' + request.method() + ' url=' + request.url().toString());
                } catch (e) {
                    debug('request <unprintable>');
                }
                return original.call(this, request);
            };
        });
    }

    // The library loads lazily; suppress its report thunk once it appears.
    if (!suppressNativeReport()) {
        const timer = setInterval(function () {
            if (suppressNativeReport()) {
                clearInterval(timer);
            }
        }, 100);
    }

    log('hooks installed');
});
});