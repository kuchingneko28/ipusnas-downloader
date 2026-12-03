/**
 * iPusnas API Client — PP2-only
 */

import { encryptPp2Borrow, popHeaders, type JwkPublicKey, type PopHeaders } from '../core/crypto';
import { getSession, saveSession } from '../core/session';
import { attestDevice, loginUser, HEADERS } from './auth';
import { BASE_URL } from './constants';
import { extractApiError, extractApiErrorText } from './errors';
import { httpFetch } from './http';
import { logger } from '../ui';
import type { AccessData, Book, BookDetail, Epustaka, LoginData, Profile, ShelfItem } from './types';

// ─── Endpoints ───────────────────────────────────────────────────────────────

// Fallback organization used when neither the book detail nor the epustaka
// record carries one.
const DEFAULT_ORG_ID = '1fe99d3c-b272-40cd-8d9c-a4871f4eaef2';

const EP = {
  SEARCH: `${BASE_URL}/api/webhook/search-book`,
  BOOK_DETAIL: `${BASE_URL}/api/webhook/book-detail`,
  EPUSTAKA: `${BASE_URL}/api/webhook/epustaka-borrow`,
  PROFILE: `${BASE_URL}/api/webhook/profile`,
  ACCESS: '/trust/api/access',
  SECURE_KEY: '/trust/api/secure_borrowkey',
  RETURN: `${BASE_URL}/api/webhook/book-return`,
  SHELF: `${BASE_URL}/api/webhook/book-borrow-shelf`,
  REFRESH_TOKEN: `${BASE_URL}/api/auth/refresh-token`,
} as const;

const log = logger.scope('api');

// ─── Fetch Helpers ───────────────────────────────────────────────────────────

async function refreshUserToken(): Promise<string> {
  const session = getSession();
  const refreshToken = session?.user?.refresh_token;
  if (!refreshToken) throw new Error('No user refresh token available.');

  log.debug('POST /api/auth/refresh-token');
  const response = await httpFetch(EP.REFRESH_TOKEN, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  log.debug(`refresh-token response ${response.status}`);
  if (!response.ok) throw new Error(`Token refresh failed: ${response.status}`);

  const responseBody = (await response.json()) as { data: LoginData } | { access_token: string };
  const loginData = 'data' in responseBody ? responseBody.data : responseBody;
  const newToken = loginData.access_token;

  const updated = { ...session, userToken: newToken, user: { ...session.user, ...loginData } as LoginData };
  saveSession(updated);
  log.debug('user token refreshed');
  return newToken;
}

let reLoginPromise: Promise<string> | null = null;

function reLogin(): Promise<string> {
  if (!reLoginPromise) {
    reLoginPromise = (async () => {
      // Try refresh first
      try {
        return await refreshUserToken();
      } catch {
        // Fall back to full login
      }

      const session = getSession();
      const email = session?.email || process.env.IPUSNAS_EMAIL;
      const password = process.env.IPUSNAS_PASSWORD;
      if (!email || !password) {
        throw new Error(
          'No credentials to re-login (set IPUSNAS_EMAIL / IPUSNAS_PASSWORD or run `ipusnas login`)',
        );
      }
      await loginUser(email, password);
      return getSession()?.userToken || '';
    })().finally(() => {
      reLoginPromise = null;
    });
  }
  return reLoginPromise;
}

async function getUserToken(): Promise<string> {
  const session = getSession();
  if (session?.userToken) return session.userToken;
  return reLogin();
}

async function apiGet<T>(url: string): Promise<T> {
  let token = await getUserToken();
  log.debug(`GET ${url}`);
  let response = await httpFetch(
    url,
    { headers: { ...HEADERS, Authorization: `Bearer ${token}` } },
    { retries: 1 },
  );

  if (response.status === 401) {
    log.debug('Token expired. Re-logging in...');
    token = await reLogin();
    response = await httpFetch(
      url,
      { headers: { ...HEADERS, Authorization: `Bearer ${token}` } },
      { retries: 1 },
    );
  }

  if (!response.ok) {
    const serverMessage = await extractApiErrorText(response);
    throw new Error(`API request failed: ${response.status} ${serverMessage}`.trim());
  }

  const responseJson = (await response.json()) as Record<string, unknown>;
  return (responseJson.data ?? responseJson) as T;
}

function buildTrustHeaders(
  deviceToken: string,
  userToken: string,
  signed: PopHeaders,
): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${deviceToken}`,
    'X-User-Authorization': `Bearer ${userToken}`,
    ...signed,
  };
}

/**
 * A rejected request must not be logged here: the command envelope
 * (runCommand) prints every error it catches exactly once, so logging in a
 * guard that propagates to it would double-print the message.
 */
async function trustPost<T>(path: string, body: Record<string, unknown>, deviceToken: string): Promise<T> {
  let userToken = await getUserToken();
  const session = getSession();
  if (!session || !session.privatePem || !session.publicJwk) {
    throw new Error('No device PoP key registered — run `ipusnas register` first.');
  }
  const { privatePem, publicJwk } = session;
  const bodyString = JSON.stringify(body);
  const bodyBytes = Buffer.from(bodyString);
  const url = `${BASE_URL}${path}`;

  function post(
    device: string,
    user: string,
    keys: { privatePem: string; publicJwk: JwkPublicKey } = { privatePem, publicJwk },
  ): Promise<Response> {
    const signed = popHeaders(keys.privatePem, keys.publicJwk, 'POST', path, bodyBytes);
    return httpFetch(url, {
      method: 'POST',
      headers: buildTrustHeaders(device, user, signed),
      body: bodyString,
    });
  }

  log.debug(`POST ${url}`);
  let response: Response;
  try {
    response = await post(deviceToken, userToken);
  } catch (error: unknown) {
    throw new Error(`Network error: ${(error as Error).message}`);
  }

  if (response.status === 401) {
    // The trust endpoints return 401 for either an expired user token or an
    // expired/revoked device token. Refresh the user token first, then the
    // device token, and retry once after each.
    log.debug('401 on trust endpoint. Refreshing user token...');
    const refreshedUser = await reLogin().catch(() => '');
    if (refreshedUser) {
      userToken = refreshedUser;
      log.debug('retrying trust request with refreshed user token');
      response = await post(deviceToken, userToken);
      log.debug(`trust retry response ${response.status}`);
    }

    if (response.status === 401) {
      log.debug('still 401. Refreshing device token...');
      const refreshedDevice = await attestDevice(true);
      const newSession = getSession();
      if (!newSession?.privatePem || !newSession.publicJwk) {
        throw new Error('Device re-attestation did not produce a PoP key.');
      }
      log.debug('retrying trust request with refreshed device token');
      response = await post(refreshedDevice, userToken, {
        privatePem: newSession.privatePem,
        publicJwk: newSession.publicJwk,
      });
      log.debug(`trust retry response ${response.status}`);
    }
  }

  if (!response.ok) {
    const serverMessage = await extractApiErrorText(response);
    throw new Error(`API error: ${serverMessage || 'request failed'} (${response.status})`);
  }

  const responseJson = (await response.json()) as { data?: T; [key: string]: unknown };
  if (responseJson.error || responseJson.success === false) {
    const serverMessage = extractApiError(responseJson);
    throw new Error(`API error: ${serverMessage || 'request failed'} (${response.status})`);
  }
  return (responseJson.data ?? responseJson) as T;
}

// ─── Catalog ─────────────────────────────────────────────────────────────────

export async function searchBooks(query: string, limit = 25, offset = 0): Promise<Book[]> {
  return apiGet<Book[]>(`${EP.SEARCH}?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`);
}

export async function getBookDetail(bookId: string): Promise<BookDetail> {
  return apiGet<BookDetail>(`${EP.BOOK_DETAIL}?book_id=${bookId}`);
}

export async function getEpustaka(bookId: string): Promise<Epustaka> {
  const list = await apiGet<Epustaka[] | Epustaka>(`${EP.EPUSTAKA}?book_id=${bookId}`);
  return Array.isArray(list) ? list[0] : list;
}

export async function getProfile(): Promise<Profile> {
  return apiGet<Profile>(EP.PROFILE);
}

export async function listShelf(limit = 50, offset = 0): Promise<ShelfItem[]> {
  return apiGet<ShelfItem[]>(`${EP.SHELF}?limit=${limit}&offset=${offset}`);
}

/** Page through the whole shelf. */
export async function listAllShelf(pageSize = 50): Promise<ShelfItem[]> {
  const size = Math.max(1, Math.floor(pageSize));
  const all: ShelfItem[] = [];
  for (let offset = 0; offset <= 10_000; offset += size) {
    const page = await listShelf(size, offset);
    all.push(...page);
    if (page.length < size) break;
  }
  return all;
}

// ─── Borrow ──────────────────────────────────────────────────────────────────

export async function borrowBook(bookId: string): Promise<BookDetail> {
  const session = getSession();
  if (!session?.user) throw new Error('User not logged in');

  const [detail, epustaka, profile] = await Promise.all([
    getBookDetail(bookId),
    getEpustaka(bookId),
    getProfile(),
  ]);

  if (!epustaka) throw new Error('No epustaka found for this book.');

  const deviceToken = await attestDevice();
  const orgId = String(detail.catalog_info?.organization_id || epustaka.organization_id || DEFAULT_ORG_ID);

  const credential = encryptPp2Borrow(
    {
      book_id: bookId,
      user_id: profile.id,
      epustaka_id: epustaka.id,
      organization_id: orgId,
      school_id: '',
      ts: Math.floor(Date.now() / 1000),
    },
    deviceToken,
  );

  await trustPost(EP.ACCESS, { credential, device_id: session.deviceId }, deviceToken);
  return detail;
}

// ─── DRM Key ─────────────────────────────────────────────────────────────────

export async function getSecureBorrowKey(
  bookId: string,
  deviceToken: string,
  borrowId = '',
  epustakaId = '',
): Promise<AccessData> {
  return trustPost<AccessData>(
    EP.SECURE_KEY,
    {
      book_id: bookId,
      borrow_id: borrowId || bookId,
      device_id: getSession()?.deviceId || '',
      epustaka_id: epustakaId,
      type: 'borrow',
    },
    deviceToken,
  );
}

// ─── Return ──────────────────────────────────────────────────────────────────

export async function returnBook(borrowBookId: string): Promise<void> {
  const body = JSON.stringify({ borrow_book_id: borrowBookId });
  const send = (token: string) =>
    httpFetch(EP.RETURN, {
      method: 'PUT',
      headers: { ...HEADERS, Authorization: `Bearer ${token}` },
      body,
    });

  let token = await getUserToken();
  let response = await send(token);

  if (response.status === 401) {
    token = await reLogin();
    response = await send(token);
  }

  if (!response.ok) {
    const serverMessage = await extractApiErrorText(response);
    throw new Error(`Return failed (${response.status}): ${serverMessage || response.statusText}`);
  }
}
