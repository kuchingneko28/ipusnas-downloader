import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { generateP256KeyPair } from '../core/crypto';
import type { SessionData } from '../core/session';

let saved: SessionData | null = null;
let currentSession: SessionData | null = null;

mock.module('../core/session', () => ({
  getSession: () => currentSession,
  saveSession: (data: SessionData) => {
    saved = data;
    currentSession = data;
  },
}));

const { isJwtExpired, refreshAttestation } = await import('../core/attestation');
const { attestDevice } = await import('../api/auth');

function jwt(expiresInSeconds: number): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds }),
  ).toString('base64url');
  return `header.${payload}.signature`;
}

describe('attestation refresh', () => {
  const { privatePem, publicJwk } = generateP256KeyPair();
  const originalFetch = global.fetch;
  let request: { url: string; init?: RequestInit } | null = null;
  let responseStatus = 200;
  let fetchCount = 0;

  beforeAll(() => {
    global.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      fetchCount++;
      request = { url: input.toString(), init };
      return new Response(
        JSON.stringify({ data: { access_token: 'new-token', refresh_token: 'new-refresh' } }),
        { status: responseStatus, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof global.fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
    mock.restore();
  });

  beforeEach(() => {
    request = null;
    saved = null;
    currentSession = null;
    responseStatus = 200;
    fetchCount = 0;
  });

  function session(overrides: Partial<SessionData> = {}): SessionData {
    return {
      deviceId: 'device-1',
      attestationToken: jwt(-60),
      attestationRefreshToken: 'refresh-1',
      privatePem,
      publicJwk,
      ...overrides,
    };
  }

  it('posts JSON with PoP headers and saves the new token pair', async () => {
    const current = session();
    await expect(refreshAttestation(current)).resolves.toBe('new-token');

    expect(request?.url).toEndWith('/trust/api/token/refresh');
    expect(request?.init?.method).toBe('POST');
    expect(request?.init?.body).toBe(JSON.stringify({ refresh_token: 'refresh-1' }));

    const headers = request?.init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe(`Bearer ${current.attestationToken}`);
    expect(headers['X-Device-Public-Key']).toBe(JSON.stringify(publicJwk));
    expect(Number(headers['X-Timestamp'])).toBeGreaterThan(1_000_000_000);

    expect(saved?.attestationToken).toBe('new-token');
    expect(saved?.attestationRefreshToken).toBe('new-refresh');
  });

  it('rejects a failed refresh', async () => {
    responseStatus = 401;
    await expect(refreshAttestation(session())).rejects.toThrow(/Attestation refresh failed: 401/);
    expect(saved).toBeNull();
  });

  it('requires a refresh token', async () => {
    await expect(refreshAttestation(session({ attestationRefreshToken: '' }))).rejects.toThrow(
      /No attestation refresh token/,
    );
  });

  it('coalesces parallel device refreshes into one request', async () => {
    currentSession = session();

    const [first, second] = await Promise.all([attestDevice(true), attestDevice(true)]);

    expect(first).toBe('new-token');
    expect(second).toBe('new-token');
    expect(fetchCount).toBe(1);
  });
});

describe('isJwtExpired', () => {
  it('detects valid and expired tokens', () => {
    expect(isJwtExpired(jwt(3600))).toBe(false);
    expect(isJwtExpired(jwt(-60))).toBe(true);
    expect(isJwtExpired('not-a-jwt')).toBe(true);
  });
});
