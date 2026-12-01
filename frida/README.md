# Frida scripts

These scripts target the Play-signed iPusnas 2.1.6 app on a rooted device with
`frida-server` running. The CLI loads them automatically:

- `register` → `ipusnas-unpin.js` + `attest-sign.js`
- `capture` → `ipusnas-unpin.js` + `drm-logger.js`

| Script | Purpose |
| --- | --- |
| `ipusnas-unpin.js` | Removes OkHttp/native pinning, blocks the `libdrm-bridge.so` watchdog, and masks the integrity probe. Spawn-only. |
| `attest-sign.js` | Swaps the app's Android Keystore PoP key for a key supplied by the CLI, triggers `performAttestation()`, and prints `[attest-session]` once the new token is saved. |
| `drm-logger.js` | Patches the four local integrity checks in `f1..f6`, logs bridge traffic, and emits `[drm-capture]` with the PP2 payload + JWT. |

## Why the key swap

2.1.6 uses Play Integrity Standard with a `requestHash` bound to the canonical
attest body. The PoP public key is transmitted in `X-Device-Public-Key`, not in
the body, so the app can perform the whole attestation while signing with the
CLI's key. The server then returns an access token whose `cnf` matches that key.

`attest-sign.js` imports the CLI's PKCS#8 key with `KeyFactory`/`Signature` and
overrides `DevicePoPManager.getPublicKeyJwk` + `signPayload`. The private key is
passed through a temporary companion script (`globalThis.IPUSNAS_PARAMS`) on
the host; it is never written to the device filesystem.

## Why `drm-logger.js` is native-only

`f6` (`decryptInMemory`) calls four local integrity checks directly, before
`libdrm.so`'s `F006`:

| offset | check |
| --- | --- |
| `+0x1744` | `/proc/self/status` → `TracerPid` |
| `+0x1830` | `/proc/self/maps` → `gum-`, `frida`, `substrate`, `xposed` |
| `+0x197c` | `/system/xbin/su`, `/system/bin/su`, `/sbin/su` |
| `+0x1aa4` | `DeviceIntegrityNative.isAdbEnabled()` |

Hooking the Java `native` methods trips the Android 17 ART GC verifier after
~15 s, so the script hooks the ELF exports directly. Offsets are for
versionCode `210000027`; re-derive them if the app updates.

## Logging

Scripts are quiet by default and emit only lifecycle/error lines. Pass
`--verbose` to the CLI (or set `globalThis.IPUSNAS_VERBOSE = true` in a prelude
script) for request, pinning, and per-call DRM details.

The machine-readable markers are always emitted:

- `[attest-session] {...}` — access/refresh token + device id
- `[drm-capture] {...}` — PP2 payload + attestation JWT

## Manual use

Registration is easiest through the CLI (it generates the keypair and the
parameter prelude):

```bash
bun src/index.ts register --force --verbose
```

DRM capture can be run by hand (open a borrowed book after it starts):

```bash
frida -U -f mam.reader.ipusnas \
  -l frida/ipusnas-unpin.js \
  -l frida/drm-logger.js
```
