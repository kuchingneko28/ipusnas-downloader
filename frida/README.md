# Frida scripts

These scripts target the Play-signed iPusnas 2.1.6 app on a rooted device with
`frida-server` running. The CLI loads them automatically:

- `register` → `ipusnas-unpin.js` + `attest-sign.js`

| Script | Purpose |
| --- | --- |
| `ipusnas-unpin.js` | Removes OkHttp/native pinning, blocks the `libdrm-bridge.so` watchdog, and masks the integrity probe. Spawn-only. |
| `attest-sign.js` | Swaps the app's Android Keystore PoP key for a key supplied by the CLI, triggers `performAttestation()`, and prints `[attest-session]` once the new token is saved. |

## Why the key swap

2.1.6 uses Play Integrity Standard with a `requestHash` bound to the canonical
attest body. The PoP public key is transmitted in `X-Device-Public-Key`, not in
the body, so the app can perform the whole attestation while signing with the
CLI's key. The server then returns an access token whose `cnf` matches that key.

`attest-sign.js` imports the CLI's PKCS#8 key with `KeyFactory`/`Signature` and
overrides `DevicePoPManager.getPublicKeyJwk` + `signPayload`. The private key is
passed through a temporary companion script (`globalThis.IPUSNAS_PARAMS`) on
the host; it is never written to the device filesystem.

## Logging

Scripts are quiet by default and emit only lifecycle/error lines. Pass
`--verbose` to the CLI (or set `globalThis.IPUSNAS_VERBOSE = true` in a prelude
script) for request, pinning, and per-call details.

The machine-readable marker is always emitted:

- `[attest-session] {...}` — access/refresh token + device id

## Manual use

Registration is easiest through the CLI (it generates the keypair and the
parameter prelude):

```bash
bun src/index.ts register --force --verbose
```
