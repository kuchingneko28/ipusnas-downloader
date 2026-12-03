# iPusnas API map

This document records the reverse-engineered surface used by `ipusnas`. It is
not an official specification and may change when the service does. Endpoints,
field names, and the DRM archive format were observed from the Android app and
the web backend.

Base URL: `https://backend-ipusnas.perpusnas.go.id` (override with
`IPUSNAS_BASE_URL`).

## Authentication

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/auth/login` | Email/password login; returns `access_token`, `refresh_token`, and the user profile |
| `POST` | `/api/auth/refresh-token` | Exchange a user refresh token for a new access token |

User requests send `Authorization: Bearer <user access token>`.

## Trust / device attestation

The app performs Play Integrity attestation and exchanges the result for a
device token bound to an Android Keystore PoP key. The CLI reproduces this with
Frida: it swaps the app's PoP key for a CLI-generated P-256 key, lets the app
attest normally, and stores the returned token. See
[`../frida/README.md`](../frida/README.md).

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/trust/api/token/refresh` | Refresh the device access token with a PoP-signed request |
| `POST` | `/trust/api/access` | Borrow a book with a PoP-signed credential |
| `POST` | `/trust/api/secure_borrowkey` | Derive the DRM archive URL and passwords |

Trust requests carry:

```text
Authorization: Bearer <device token>
X-User-Authorization: Bearer <user token>
X-PoP-*: <signature headers over method + path + body>
```

The PoP headers are produced by `popHeaders()` in `src/core/crypto.ts`. A `401`
is ambiguous between an expired user token and an expired device token, so the
client refreshes the user token first and re-attests second, retrying once
after each.

## Catalogue and shelf

All non-trust endpoints below are GETs that return `{ data: ... }` (the client
also accepts a bare array/object).

| Method | Path | Query | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/webhook/search-book` | `q`, `limit`, `offset` | Catalogue search |
| `GET` | `/api/webhook/book-detail` | `book_id` | Title, author, organization |
| `GET` | `/api/webhook/epustaka-borrow` | `book_id` | Epustaka record used for borrowing |
| `GET` | `/api/webhook/profile` | — | Current user id/profile |
| `GET` | `/api/webhook/book-borrow-shelf` | `limit`, `offset` | Borrowed books |

Shelf pagination: request `limit` items at a time, increasing `offset`, until a
page contains fewer than `limit` items. `listAllShelf()` in
`src/api/client.ts` implements this with a hard stop at offset 10,000.

Search pagination uses the same shape; `--all` walks pages until a short page is
returned.

## Borrow flow

1. `GET /api/webhook/book-detail?book_id=...`
2. `GET /api/webhook/epustaka-borrow?book_id=...`
3. `GET /api/webhook/profile`
4. Build a borrow payload:
   ```json
   {
     "book_id": "...",
     "user_id": "...",
     "epustaka_id": "...",
     "organization_id": "...",
     "school_id": "",
     "ts": 1700000000
   }
   ```
5. Encrypt it with the PP2 scheme (`encryptPp2Borrow()`), send
   `{ credential, device_id }` to `POST /trust/api/access`.

## Download flow

1. `POST /trust/api/secure_borrowkey` with:
   ```json
   {
     "book_id": "...",
     "borrow_id": "...",
     "device_id": "...",
     "epustaka_id": "...",
     "type": "borrow"
   }
   ```
2. The response provides `url_file` (short-lived CDN URL) and an encrypted
   `payload`/`password` pair.
3. `decryptDrmPassword()` derives two passwords:
   - PDF: the full decrypted password.
   - EPUB: the last 64 characters of the decrypted password.
4. The downloaded file is a zip with an `.mdrm` extension.
   - A `.moco` entry means PDF; decrypt it with
     `qpdf --password-file=... --decrypt`.
   - Otherwise the archive is an EPUB; extract it with the password and rebuild
     the zip so `mimetype` is the first entry and stored uncompressed.

## Return flow

| Method | Path | Body |
| --- | --- | --- |
| `PUT` | `/api/webhook/book-return` | `{ borrow_book_id }` |

`borrow_book_id` is the shelf item `id`, not the catalogue `book_id`.

## Error handling

- API errors are returned as `{ error }`, `{ success: false }`, or a non-2xx
  status with a message. `extractApiError()` / `extractApiErrorText()` normalise
  these into one string.
- `401` on a normal user endpoint triggers one user re-login (refresh token,
  then full login with `IPUSNAS_EMAIL`/`IPUSNAS_PASSWORD`).
- `401` on a trust endpoint triggers a user refresh and, if still rejected, a
  device re-attestation.
- Requests time out after 30 seconds. GETs retry once on network errors and
  transient `5xx`/`429`; mutating trust calls are never retried automatically.
