# Frida scripts

These scripts are used **only by `ipusnas register`**, to obtain a device
attestation token bound to a CLI-owned PoP key. Normal `login`, `search`,
`shelf`, `download`, and `return` commands do not use Frida.

The old DRM-capture path (`capture` + `drm-logger.js`) has been removed.
Downloads now use the CLI session created by `register`.

## Requirements

- a rooted Android device with USB debugging enabled
- `frida-server` running as root on the device
- `frida-tools` installed on the host (`pip install frida-tools`)
- the **Play-signed** iPusnas 2.1.6 app (`mam.reader.ipusnas`), not a repack

Do not repack the APK. Version 2.1.6 enforces Play Integrity, and a re-signed
APK produces a failing integrity verdict.

## Files

| Script | Purpose |
| --- | --- |
| `ipusnas-unpin.js` | Disables OkHttp/native pinning, blocks the `libdrm-bridge.so` watchdog, masks the integrity probe, and suppresses breach reporting. Must be loaded while spawning. |
| `attest-sign.js` | Swaps the app's PoP key for the CLI key, triggers the app's normal attestation, and emits `[attest-session]` when the token is stored. |

## How registration works

1. The CLI generates a P-256 keypair.
2. It writes a temporary host-side prelude defining:

   ```js
   globalThis.IPUSNAS_PARAMS = {
     privateKeyDerB64,
     publicJwk,
     timeoutMs,
     baseUrl,
   };
   ```

3. It spawns the app under Frida with:
   - the prelude
   - `ipusnas-unpin.js`
   - `attest-sign.js`
4. `attest-sign.js` overrides `DevicePoPManager.getPublicKeyJwk` and
   `signPayload` so the app signs with the CLI key.
5. It triggers `performAttestation()` and polls the app's preferences.
6. The app performs Play Integrity normally. The server returns an access token
   bound to the CLI key.
7. The script prints the token pair and device id as `[attest-session] {...}`.
8. The CLI saves them to `./config.json` (mode `0600`) and deletes the
   temporary prelude.

The private key is never written to the device filesystem; it only exists in
the temporary prelude on the host.

## Why the key swap

2.1.6 uses Play Integrity Standard with a `requestHash` bound to the canonical
attest body. The PoP public key is sent in `X-Device-Public-Key`, not in the
body, so the app can complete attestation while signing with the CLI key. The
server then issues a token whose `cnf` matches that key.

## Logging

Scripts are quiet by default. Pass `--verbose` to the CLI to forward their
tagged lines:

```bash
bun src/index.ts register --force --verbose
```

The machine-readable marker is always emitted:

```text
[attest-session] {"access_token":"...","refresh_token":"...","device_id":"..."}
```

The CLI consumes that marker and does not print the token values.

## Manual use

Registration through the CLI is preferred:

```bash
bun src/index.ts register --force
```

For debugging, keep the Frida CLI open:

```bash
frida -U -f mam.reader.ipusnas \
  -l /tmp/ipusnas-attest-params.js \
  -l frida/ipusnas-unpin.js \
  -l frida/attest-sign.js
```

The parameters file must define `globalThis.IPUSNAS_PARAMS` as shown above and
must be loaded **before** the other scripts.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `frida CLI was not found` | Install `frida-tools`; confirm `frida` is on `PATH`. |
| `unable to find a device` | Run `frida-ls-devices`; check `adb devices` and USB authorization. |
| `frida-server` connection refused | Start `frida-server` as root on the device. |
| `missing attestation parameters` | The prelude was not loaded or `IPUSNAS_PARAMS` is malformed. |
| `attestation token timeout` | App version mismatch, Play Integrity failure, or network problem. Try `--timeout 120`. |
| `ClassNotFoundException` / missing method | The app version changed; class names or native offsets need updating. |
| Pinning errors | Installing a trusted CA does not remove pinning; make sure `ipusnas-unpin.js` loaded before the app. |
| App closes immediately | Spawn the app with `-f`; do not attach to a running instance. |

Native offsets in `ipusnas-unpin.js` are for versionCode `210000027` (2.1.6).
Re-derive them if the app updates.

## Security

- `./config.json` contains device tokens and a private key; keep it `0600`.
- Frida parameters live in a temporary host file and are deleted after use.
- Do not share verbose Frida logs; they may contain request details.
