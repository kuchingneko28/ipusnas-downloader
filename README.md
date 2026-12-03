# iPusnas Downloader

A CLI tool to search, borrow, download, and decrypt books from the iPusnas (National Library of Indonesia) digital library.

`ipusnas` signs in with your account, borrows titles from the catalogue, downloads the MDRM package from its CDN, and decrypts PDF (via qpdf) and EPUB files locally. Registration uses a Frida key swap against the Play-signed Android app, so no repacked APK is needed. Built with Bun and TypeScript.

![License](https://img.shields.io/badge/license-MIT-blue)
![Version](https://img.shields.io/github/package-json/v/kuchingneko28/ipusnas-downloader)
![CI](https://github.com/kuchingneko28/ipusnas-downloader/actions/workflows/ci.yml/badge.svg)

## Features

- **Search & borrow** — search the catalogue with pagination, then borrow a result.
- **Your shelf** — list borrowed books, pick one or many, and download them in parallel.
- **Auto-decryption** — PDF via qpdf, EPUB rebuilt with a spec-compliant `mimetype` entry.
- **PoP registration** — registers a device key through Frida on the Play-signed 2.1.6 app.
- **Auto-session** — access tokens refresh transparently; refresh tokens last 7 days.
- **Scriptable** — `--json`, `--quiet`, `-v`, and `--non-interactive`, with clean stdout/stderr separation.
- **Doctor** — one command to check your session, attestation, config, frida, and qpdf.
- **Portable** — a single compiled binary; `bun run setup` installs a checksum-verified qpdf.

## Requirements

- [Bun](https://bun.sh) 1.4 or newer
- An iPusnas account
- Optional: a system `qpdf` (otherwise setup installs a pinned build on Linux x64 / Windows x64)
- For registration only: a rooted Android device with USB debugging, `frida-server`, and the Play-signed iPusnas 2.1.6 app

## Quick start

### From source

```bash
git clone https://github.com/kuchingneko28/ipusnas-downloader.git
cd ipusnas-downloader
bun run setup       # install deps, fetch qpdf, build ./bin/ipusnas
./bin/ipusnas login
./bin/ipusnas register
./bin/ipusnas shelf
```

`bun run setup` downloads a pinned qpdf release and verifies its SHA-256 checksum before extracting it, so a tampered download is never executed.

### From the source tree

```bash
bun run start login
bun run start shelf
```

## Usage

### Login

```bash
./bin/ipusnas login
```

Or skip the prompt with environment variables:

```bash
export IPUSNAS_EMAIL="your@email.com"
export IPUSNAS_PASSWORD="yourpassword"
```

Passwords are never stored. The session file is written atomically with `0600` permissions to `./config.json` in the project directory.

### Register (one-time, per device)

Registration runs on the **Play-signed 2.1.6 app** (repacking breaks Play Integrity) through Frida:

```bash
./bin/ipusnas register          # reuse a valid session when possible
./bin/ipusnas register --force  # force a fresh attestation
```

The CLI generates a P-256 keypair, spawns the untouched app under Frida, swaps the app's Android Keystore PoP key for the CLI key, and lets the app perform its normal Play Integrity attestation. The resulting token is bound to the CLI key and saved to the config file; `attestDevice()` reuses and refreshes it automatically.

Requirements: `frida` + `frida-server` on the device, and the app installed. The `frida/` directory must be next to the source checkout or the compiled binary. See [frida/README.md](frida/README.md) for the full flow and troubleshooting.

Session lifetime: the access token lasts **1 hour**; the refresh token lasts **7 days**. After 7 days, run `register --force` again.

### Search & borrow

```bash
./bin/ipusnas search "prabowo"
```

_Displays matching books; select one to borrow. Use `shelf` to download or return a borrowed book._

Without a TTY (or with `--non-interactive`) the command prints the result list and exits. Add `--json` for machine-readable output:

```bash
./bin/ipusnas search "prabowo" --json
./bin/ipusnas search "politik" --limit 50 --offset 50
./bin/ipusnas search "politik" --all --json
```

### Shelf

```bash
# Interactive multi-select (scrolling window); the first entry selects everything
./bin/ipusnas shelf

# Filter by format
./bin/ipusnas shelf -t pdf
./bin/ipusnas shelf -t epub

# List without downloading (safe to pipe)
./bin/ipusnas shelf --list
./bin/ipusnas shelf --json > library.json

# Re-download books you already have, four at a time
./bin/ipusnas shelf --force -c 4

# Pick a borrowed book to return
./bin/ipusnas shelf --return
```

`--list` and `--json` skip the picker and print your shelf to **stdout**; they are non-interactive and never prompt.

### Download and return

```bash
# Download by book ID or URL
./bin/ipusnas download <book-id>
./bin/ipusnas download "https://ipusnas.perpusnas.go.id/book/uuid-here"

# Overwrite an existing download
./bin/ipusnas download <book-id> --force

# Return a borrowed book by ID, URL, or title
./bin/ipusnas return <book-id-or-url>
./bin/ipusnas return "Show and Tell"
```

By default books are saved flat:

```text
downloads/
└── Dumai dan Kearifan Lokal....pdf
```

Use `--folder` for one directory per book and `--metadata` for a sidecar:

```bash
./bin/ipusnas download <book-id> --folder --metadata
```

```text
downloads/
└── Dumai dan Kearifan Lokal..../
    ├── Dumai dan Kearifan Lokal....pdf
    └── Dumai dan Kearifan Lokal....info.json
```

## Commands

| Command | Description |
| --- | --- |
| `login` | Authenticate with iPusnas |
| `logout` | Clear the saved user session (keeps device registration) |
| `register` | Register a PoP device key via Frida |
| `search [query]` | Search the catalogue and pick an action |
| `shelf` | Browse your shelf and download items |
| `borrow <id or URL>` | Borrow a book by ID or URL |
| `download <id or URL>` | Download and decrypt a borrowed book |
| `return <id or URL or title>` | Return a borrowed book |
| `doctor` | Check session, attestation, config, frida, and qpdf |

## Options

Global options:

| Option | Description |
| --- | --- |
| `-v, --verbose` | Show debug details |
| `--quiet` | Only show warnings and errors |
| `--json` | Print one JSON result on stdout (logs stay on stderr) |
| `--non-interactive` | Disable interactive prompts |
| `-o, --output <dir>` | Directory for downloaded books (default: `downloads/`) |
| `--folder` | Put each book in its own folder |
| `--metadata` | Write an `info.json` sidecar next to each book |
| `-V, --version` | Print the version |
| `-h, --help` | Show help for the CLI or a command |

Command options:

| Option | Description |
| --- | --- |
| `-t, --type <type>` | Shelf filter: `pdf` or `epub` (`shelf`) |
| `-l, --list` | List the shelf without downloading (`shelf`) |
| `-c, --concurrent <n>` | Concurrent downloads, default 1 (`shelf`) |
| `-f, --force` | Re-download and overwrite books that already exist (`shelf`/`download`) |
| `-r, --return` | Pick a borrowed book to return instead of downloading (`shelf`) |
| `--limit <n>` | Search results per page, default 25 (`search`) |
| `--offset <n>` | Starting result offset (`search`) |
| `--all` | Fetch every result page (`search`, non-interactive/JSON) |
| `--timeout <seconds>` | Frida attestation timeout, default 60 (`register`) |

Colors are enabled only on a TTY. Use `NO_COLOR=1` to disable them or `FORCE_COLOR=1` to force them; JSON output is always uncolored. Results go to stdout and diagnostics go to stderr, so pipes stay clean.

## Environment

All settings are per-invocation flags or environment variables; nothing besides the session is persisted.

| Variable | Effect |
| --- | --- |
| `IPUSNAS_EMAIL` | Non-interactive login email |
| `IPUSNAS_PASSWORD` | Non-interactive login password |
| `IPUSNAS_OUTPUT_DIR` | Default output directory |
| `IPUSNAS_CONCURRENCY` | Default concurrent downloads |
| `IPUSNAS_FOLDER` | Set to `1` for one folder per book |
| `IPUSNAS_METADATA` | Set to `1` to write `info.json` sidecars |
| `IPUSNAS_NO_INPUT` | Set to `1` to force non-interactive mode |
| `IPUSNAS_CONFIG` | Session file path (default: `./config.json`) |
| `IPUSNAS_BASE_URL` | API base URL override |
| `QPDF_PATH` | Use a specific qpdf binary instead of `bin/qpdf` |

## Development

```bash
bun run test           # unit tests (isolated)
bun run check          # typecheck + fmt check + tests
bun run fmt            # format with Bun
bun run build          # bin/ipusnas
bun run build:all      # Linux + Windows binaries in dist/
```

Tests run offline and never call iPusnas. The real-API integration test is opt-in:

```bash
IPUSNAS_INTEGRATION=1 bun test --isolate src/tests/integration.test.ts
```

The reverse-engineered API surface is documented in [docs/API-MAP.md](docs/API-MAP.md).

## How it works

1. Authenticates with iPusnas using email/password (or a saved session).
2. Borrows a book by signing a PoP credential with the device key, then calling the trust `/access` endpoint.
3. Downloads the MDRM archive from the short-lived URL returned by `/secure_borrowkey`.
4. Decrypts the archive:
   - **PDF** — qpdf with the derived archive password.
   - **EPUB** — extracts with the archive password and rebuilds a spec-compliant zip.
5. Saves to `downloads/`, swapping the finished file into place atomically.

API requests time out after 30 seconds. GET requests retry once on network errors or transient 5xx/429 responses; borrow, return, login, and refresh are never retried automatically.

## Disclaimer

This tool is for **educational and archival purposes only**. Please respect copyright laws and the terms of service of the National Library of Indonesia.
