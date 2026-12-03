/**
 * Device attestation primitives: JWT expiry checks and PoP-signed refresh.
 * Registration itself is performed by the Frida key-swap script in `register`.
 */

import { popHeaders } from './crypto';
import { saveSession, type SessionData } from './session';
import { BASE_URL } from '../api/constants';
import { extractApiErrorText } from '../api/errors';
import { httpFetch } from '../api/http';
import { logger } from '../ui';

export const REFRESH_PATH = '/trust/api/token/refresh';
const REFRESH_URL = `${BASE_URL}${REFRESH_PATH}`;
const log = logger.scope('attestation');

export function jwtExpiresAt(token: string): Date | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as {
      exp?: number;
    };
    return typeof payload.exp === 'number' ? new Date(payload.exp * 1000) : null;
  } catch {
    return null;
  }
}

export function isJwtExpired(token: string): boolean {
  const expiresAt = jwtExpiresAt(token);
  return !expiresAt || Date.now() > expiresAt.getTime();
}

/** Exchange the refresh token for a new access token, signed with the CLI key. */
export async function refreshAttestation(session: SessionData): Promise<string> {
  if (!session.attestationRefreshToken) throw new Error('No attestation refresh token');
  if (!session.privatePem || !session.publicJwk) throw new Error('No device PoP key');

  // 2.1.6 sends the refresh token as JSON (AttestationTokenAuthenticator).
  const body = JSON.stringify({ refresh_token: session.attestationRefreshToken });
  const signedHeaders = popHeaders(
    session.privatePem,
    session.publicJwk,
    'POST',
    REFRESH_PATH,
    Buffer.from(body),
  );

  log.debug(`POST ${REFRESH_URL}`);
  const response = await httpFetch(REFRESH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...signedHeaders,
      Authorization: `Bearer ${session.attestationToken || ''}`,
    },
    body,
  });

  if (!response.ok) {
    const serverMessage = await extractApiErrorText(response);
    throw new Error(`Attestation refresh failed: ${response.status} ${serverMessage}`.trim());
  }

  const responseBody = (await response.json()) as {
    data?: { access_token?: string; device_attestation_token?: string; refresh_token?: string };
    access_token?: string;
    device_attestation_token?: string;
    refresh_token?: string;
  };
  const data = responseBody.data ?? responseBody;
  const token = String(data.access_token || data.device_attestation_token || '');
  if (!token) throw new Error('Attestation refresh returned no access token');

  saveSession({
    ...session,
    attestationToken: token,
    attestationRefreshToken: String(data.refresh_token || session.attestationRefreshToken),
  });

  return token;
}
