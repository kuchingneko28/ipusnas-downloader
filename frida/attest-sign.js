/*
 * iPusnas 2.1.6 — attest with the CLI's own PoP key.
 *
 * Instead of replaying the attestation body, this swaps the app's Android
 * Keystore key for the CLI's P-256 key while the app performs its normal
 * attestation flow. The server then issues an access token bound to the CLI
 * key, which the CLI can reuse and refresh.
 *
 * The CLI writes a tiny companion script defining
 * `globalThis.IPUSNAS_PARAMS = { privateKeyDerB64, publicJwk }` and loads it
 * before this file, so the private key never touches the device filesystem.
 *
 * Load with the unpin script (spawn-only):
 *   frida -U -f mam.reader.ipusnas \
 *     -l /tmp/attest-params.js \
 *     -l frida/ipusnas-unpin.js \
 *     -l frida/attest-sign.js
 */

'use strict';

(function () {

const TAG = '[attest-sign]';
const MARKER = '[attest-session] ';

function log() {
    console.log.apply(console, [TAG].concat(Array.prototype.slice.call(arguments)));
}

const VERBOSE = !!(typeof globalThis !== 'undefined' && globalThis.IPUSNAS_VERBOSE);

function debug() {
    if (VERBOSE) log.apply(null, arguments);
}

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

whenJavaReady(function () {
    Java.perform(function () {
        const params = (typeof globalThis !== 'undefined' && globalThis.IPUSNAS_PARAMS) || {};
        const privateKeyDerB64 = params.privateKeyDerB64;
        const publicJwk = params.publicJwk;
        if (!privateKeyDerB64 || !publicJwk) {
            log('missing attestation parameters');
            return;
        }

        const timeoutMs = Number(params.timeoutMs) > 0 ? Number(params.timeoutMs) : 60000;
        const maxAttempts = Math.max(1, Math.ceil(timeoutMs / 500));
        const trustBaseUrl = typeof params.baseUrl === 'string' && params.baseUrl
            ? params.baseUrl
            : 'https://backend-ipusnas.perpusnas.go.id/trust/';
        debug('timeoutMs=' + timeoutMs + ' trust=' + trustBaseUrl);

        const Base64 = Java.use('android.util.Base64');
        const KeyFactory = Java.use('java.security.KeyFactory');
        const PKCS8EncodedKeySpec = Java.use('java.security.spec.PKCS8EncodedKeySpec');
        const Signature = Java.use('java.security.Signature');
        const StandardCharsets = Java.use('java.nio.charset.StandardCharsets');
        const JavaString = Java.use('java.lang.String');

        let privateKey;
        try {
            const keyBytes = Base64.decode(privateKeyDerB64, Base64.DEFAULT.value);
            privateKey = KeyFactory.getInstance('EC').generatePrivate(PKCS8EncodedKeySpec.$new(keyBytes));
            log('pop key imported');
        } catch (error) {
            log('key import failed error=' + error.message);
            return;
        }

        function signPayload(payload) {
            if (payload === null || payload === undefined) return '';
            const signer = Signature.getInstance('SHA256withECDSA');
            signer.initSign(privateKey);
            const javaString = JavaString.$new(payload);
            signer.update(javaString.getBytes(StandardCharsets.UTF_8.value));
            const signature = signer.sign();
            return Base64.encodeToString(
                signature,
                Base64.URL_SAFE.value | Base64.NO_WRAP.value | Base64.NO_PADDING.value,
            );
        }

        const PoPManager = Java.use('com.aksaramaya.core.token.attestation.DevicePoPManager');
        PoPManager.getPublicKeyJwk.implementation = function () {
            return publicJwk;
        };
        PoPManager.signPayload.implementation = function (payload) {
            return signPayload(payload);
        };
        log('pop key swap installed');

        // The app persists the issued token through PreferenceManager. Read it
        // directly instead of hooking OkHttp: Java hooking on Android 17 can
        // trip the ART GC verifier, while plain method calls are safe. The
        // class may not be initialised yet, so retry on every poll.
        const PreferenceManager = Java.use('com.aksaramaya.core.preference.PreferenceManager');
        let preferences = null;
        let previousToken = null;
        let attempts = 0;
        const poll = setInterval(function () {
            attempts += 1;
            try {
                if (preferences === null) preferences = PreferenceManager.b();
                const token = preferences.getString('attestation_access_token', '');
                if (previousToken === null) previousToken = token;
                if (token && token !== previousToken) {
                    clearInterval(poll);
                    log('attestation token captured');
                    console.log(MARKER + JSON.stringify({
                        access_token: token,
                        refresh_token: preferences.getString('attestation_refresh_token', ''),
                        device_id: preferences.getString('attestation_device_id', ''),
                    }));
                    return;
                }
            } catch (error) {
                debug('preference poll attempt=' + attempts + ' error=' + error.message);
            }
            if (attempts > maxAttempts) {
                clearInterval(poll);
                log('attestation token timeout');
            }
        }, 500);

        let triggerAttempts = 0;
        const trigger = setInterval(function () {
            triggerAttempts += 1;
            if (triggerAttempts > maxAttempts) {
                clearInterval(trigger);
                log('app did not become ready before timeout');
                return;
            }
            try {
                const application = Java.use('android.app.ActivityThread').currentApplication();
                if (application === null) return;
                clearInterval(trigger);
                const Repository = Java.use('mam.reader.ilibrary.core.api.DeviceAttestationRepository');
                const repository = Repository.$new(trustBaseUrl);
                const ViewModel = Java.use('mam.reader.ilibrary.attestation.DeviceAttestationViewModel');
                const viewModel = ViewModel.$new(repository, application);
                log('triggering attestation');
                viewModel.performAttestation();
            } catch (error) {
                clearInterval(trigger);
                log('trigger failed error=' + (error.message || String(error)));
            }
        }, 500);
    });
});

})();
