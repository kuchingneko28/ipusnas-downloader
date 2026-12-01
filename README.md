# iPusnas Downloader CLI

A CLI tool to search, borrow, download, and decrypt books from the iPusnas (National Library of Indonesia) digital library ecosystem.

![License](https://img.shields.io/badge/license-MIT-blue)
![Version](https://img.shields.io/badge/version-1.1.0-green)
![CI](https://github.com/kuchingneko28/ipusnas-downloader/actions/workflows/ci.yml/badge.svg)

## Features

- **Search & Borrow** — interactive catalog search with pagination; borrow books.
- **Auto-Decryption** — downloads and decrypts DRM-protected PDF (via qpdf) and EPUB from MDRM archives.
- **PoP Registration** — registers the device PoP key via Frida on the Play-signed 2.1.6 app (no repack).
- **Auto-Session** — transparent attestation refresh for 7 days; no re-login mid-session.
- **Interactive** — clack prompts, spinners, and a unified command flow.
- **Doctor** — health check for your session and device registration.

## Prerequisites

- **Bun** — this project uses [Bun](https://bun.sh) as runtime and package manager (1.4+ for `bun fmt`).
- **QPDF** — required for PDF decryption. The setup script auto-installs it for Linux x64 and Windows x64; on other platforms install `qpdf` yourself (or point to it via `QPDF_PATH`).
- **Android device** — for registration: a rooted device with USB debugging, `frida-server`, and the Play-signed iPusnas 2.1.6 app.

## Installation

1. Clone the repository:

   ```bash
   git clone https://github.com/kuchingneko28/ipusnas-downloader.git
   cd ipusnas-downloader
   ```

2. Run the setup script:

   ```bash
   bun run setup
   ```

   This installs dependencies (`bun install`), downloads the correct `qpdf` binary for your OS, and builds the project to `bin/ipusnas`.

3. Verify installation:

   ```bash
   # From source
   bun run start doctor

   # Or using the binary
   ./bin/ipusnas doctor
   ```

4. Optional developer check:

   ```bash
   bun run fmt        # format src with bun fmt
   bun run check      # tsc + fmt check + isolated tests
   ```

   The real-API integration test is opt-in:

   ```bash
   IPUSNAS_INTEGRATION=1 bun test --isolate src/tests/integration.test.ts
   ```

## Frida setup (registration)

Registration uses the **Play-signed** app (do not repack it — 2.1.6 enforces
Play Integrity). Install `frida` on the host and run `frida-server` as root on
the device:

```bash
# host
pip install frida-tools

# device (as root)
adb push frida-server /data/local/tmp/
adb shell "su -c 'chmod 755 /data/local/tmp/frida-server'"
adb shell "su -c 'nohup /data/local/tmp/frida-server -D >/data/local/tmp/frida.log 2>&1 &'"
```

The CLI spawns the app, swaps the app's PoP key for a CLI-generated key, and
lets the app perform Play Integrity normally. The resulting token is bound to
the CLI key. Frida is only used by `register`; every other command uses the
saved session.

See [frida/README.md](frida/README.md) for the full flow, runtime parameters,
and troubleshooting.

## Usage

Run commands with `bun run start <command>` or the built binary `./bin/ipusnas <command>`.

Global options:

| Option | Description |
| --- | --- |
| `--verbose` | Debug output, including forwarded Frida logs |
| `--quiet` | Only show warnings and errors |
| `--json` | Print one JSON result on stdout (diagnostics still go to stderr) |
| `--non-interactive` | Disable interactive prompts |
| `--output <dir>` | Directory for downloaded books (default: `./downloads`) |
| `--folder` | Put each book in its own folder |
| `--metadata` | Write an `info.json` sidecar next to each book |

Colors are enabled only on a TTY. Use `NO_COLOR=1` to disable them or `FORCE_COLOR=1`
to force them; `--json` output is always uncolored.

Results go to stdout; logs go to stderr. `--verbose` adds scoped debug lines,
while `--quiet` keeps only warnings and errors.

API requests time out after 30 seconds. GET requests retry once on network
errors or transient 5xx/429 responses; borrow, return, login, and refresh are
never retried automatically.

| Command | Description |
| --- | --- |
| `login [--email] [--password]` | Login to iPusnas |
| `register [--force] [--timeout <s>]` | Register a PoP device key via Frida |
| `search [query]` | Search catalog — pick an action from the results |
| `shelf` | List borrowed books — select to download or return |
| `borrow <id or URL>` | Borrow a book by ID or URL |
| `download <id or URL>` | Download and decrypt a borrowed book |
| `return <id or URL>` | Return a borrowed book by ID, URL, or title |
| `doctor` | Check session, attestation, and qpdf health |

### 1. Login

```bash
./bin/ipusnas login
```

_Prompts for your iPusnas email and password. All other commands log in automatically if needed._

**Auto-Login (optional):** skip the prompt with environment variables:

```bash
export IPUSNAS_EMAIL="your@email.com"
export IPUSNAS_PASSWORD="yourpassword"
```

Passwords are **never stored** in `config.json`. The session file is written atomically with `0600` permissions; any legacy password field is removed on the next save.

### 2. Register (one-time, per device)

On the **Play-signed 2.1.6 app** (repacking breaks Play Integrity), registration
runs through Frida:

```bash
./bin/ipusnas register          # reuse a valid session when possible
./bin/ipusnas register --force  # force a fresh attestation
```

The CLI generates a P-256 keypair, spawns the untouched app under Frida, swaps
the app's Android Keystore PoP key for the CLI key, and lets the app perform its
normal Play Integrity attestation. The resulting access/refresh token is bound
to the CLI key and saved to `config.json`; `attestDevice()` reuses and refreshes
it automatically.

Requirements: `frida` + `frida-server` on the device, and the app installed.
The `frida/` directory must be next to the source checkout or the compiled
binary. No patched APK or `TriggerAttestActivity` is used.

Session lifetime: the access token lasts **1 hour**; the refresh token lasts
**7 days**. `attestDevice()` refreshes automatically. After 7 days, run
`register --force` again.

### 3. Search & Borrow

```bash
./bin/ipusnas search "prabowo"
```

_Displays matching books; select one to borrow. Use `shelf` to download or return a borrowed book._

Borrowed books are marked `[borrowed]` in the list and include `"borrowed": true` in `--json` output.

Without a TTY (or with `--non-interactive`) the command prints the result list and exits. Add
`--json` for machine-readable output:

```bash
./bin/ipusnas search "prabowo" --json
```

Pagination options:

```bash
./bin/ipusnas search "politik" --limit 50 --offset 50
./bin/ipusnas search "politik" --all --json
```

### 4. Direct Download

If you already have the book URL or ID:

```bash
./bin/ipusnas download "https://ipusnas.perpusnas.go.id/book/uuid-here"
```

Choose a different output directory with `--output`:

```bash
./bin/ipusnas download <book-id> --output ~/Books
```

By default books are saved flat:

```text
~/Books/Dumai dan Kearifan Lokal....pdf
```

Use `--folder` for one directory per book and `--metadata` for a sidecar:

```bash
./bin/ipusnas download <book-id> --folder --metadata
```

```text
~/Books/Dumai dan Kearifan Lokal..../
  Dumai dan Kearifan Lokal....pdf
  Dumai dan Kearifan Lokal....info.json
```

### 5. Shelf & Return

```bash
./bin/ipusnas shelf
./bin/ipusnas return <book-id-or-url>
./bin/ipusnas return "Show and Tell"
```

### 6. Doctor

```bash
./bin/ipusnas doctor --verbose
```

### 7. Custom QPDF Path (optional)

Point to your own `qpdf` binary instead of the bundled one:

```bash
export QPDF_PATH="/usr/bin/qpdf"
```

## Disclaimer

This tool is for **educational and archival purposes only**. Please respect copyright laws and the terms of service of the National Library of Indonesia.
