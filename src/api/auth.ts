/**
 * iPusnas Auth — user login and device attestation lifecycle.
 *
 * Registration is performed by the Frida key-swap script (`register`); this
 * module only reuses and refreshes the resulting device session.
 */

import { refreshAttestation, isJwtExpired } from '../core/attestation';
import { getSession, saveSession, type SessionData } from '../core/session';
import { maskEmail } from '../utils/format';
import { logger } from '../ui';
import { BASE_URL } from './constants';
import { httpFetch } from './http';
import type { LoginData, LoginResponse } from './types';

export { isJwtExpired, jwtExpiresAt } from '../core/attestation';

// ─── Endpoints ───────────────────────────────────────────────────────────────

const LOGIN_URL = `${BASE_URL}/api/auth/login`;

// ─── Headers ─────────────────────────────────────────────────────────────────

export const HEADERS = {
  'User-Agent': 'okhttp/5.3.2',
  'Content-Type': 'application/vnd.api+json',
  Accept: 'application/vnd.api+json',
};

const log = logger.scope('auth');

// ─── Device Attestation ──────────────────────────────────────────────────────

/** Shared in-flight refresh so parallel downloads never refresh the same token twice. */
let refreshPromise: Promise<string> | null = null;

function refreshDeviceToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      // Re-read the session inside the shared promise: another refresh may have
      // rotated the token between the caller's check and this call.
      const current = getSession();
      if (!current?.attestationRefreshToken || !current.privatePem || !current.publicJwk) {
        throw new Error('No attestation refresh token');
      }
      return refreshAttestation(current);
    })().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * Return a usable attestation token, refreshing it when possible.
 * A missing/expired session is re-registered with `ipusnas register --force`.
 */
export async function attestDevice(force = false): Promise<string> {
  const session = getSession();

  if (!force && session?.attestationToken && session?.privatePem && !isJwtExpired(session.attestationToken)) {
    log.debug('reusing valid attestation token');
    return session.attestationToken;
  }

  if (session?.attestationRefreshToken && session?.privatePem && session?.publicJwk) {
    try {
      log.debug('attempting attestation refresh');
      return await refreshDeviceToken();
    } catch (error: unknown) {
      log.debug(`refresh failed: ${(error as Error).message}`);
    }
  }

  throw new Error(
    'Device attestation expired or missing — run `ipusnas register --force` to re-attest via Frida.',
  );
}

// ─── Login ───────────────────────────────────────────────────────────────────

export async function loginUser(email?: string, password?: string): Promise<LoginData> {
  const resolvedEmail = email || process.env.IPUSNAS_EMAIL;
  const resolvedPassword = password || process.env.IPUSNAS_PASSWORD;
  if (!resolvedEmail || !resolvedPassword)
    throw new Error('Email and Password required (env: IPUSNAS_EMAIL, IPUSNAS_PASSWORD)');

  log.debug(`POST ${LOGIN_URL}`);
  const response = await httpFetch(LOGIN_URL, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ email: resolvedEmail, password: resolvedPassword }),
  });

  const text = await response.text();
  let loginBody: LoginResponse;
  try {
    loginBody = JSON.parse(text);
  } catch {
    // Never embed the raw body: it may echo credentials back.
    throw new Error(`Login failed (not JSON): ${response.status}`);
  }

  if (!response.ok || (!loginBody.success && !loginBody.data)) {
    throw new Error(loginBody.message || `Login failed: ${response.status}`);
  }

  const currentSession: SessionData = getSession() || { deviceId: '' };
  saveSession({
    ...currentSession,
    userToken: loginBody.data?.access_token,
    email: resolvedEmail,
    user: loginBody.data,
  });
  log.debug(`login success email=${maskEmail(resolvedEmail)} user_id=${loginBody.data?.id}`);

  return loginBody.data!;
}
