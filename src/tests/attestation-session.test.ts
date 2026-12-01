import { describe, expect, it } from 'bun:test';
import {
  ATTEST_SESSION_MARKER,
  parseAttestationSessionLine,
  waitForAttestationSession,
} from '../core/attestation-session';

function sessionLine(): string {
  return `${ATTEST_SESSION_MARKER}${JSON.stringify({
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    device_id: 'device-1',
  })}\n`;
}

describe('attestation session parsing', () => {
  it('parses an access/refresh token pair', () => {
    expect(parseAttestationSessionLine(sessionLine().trim())).toEqual({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      device_id: 'device-1',
    });
  });

  it('rejects sessions without an access token', () => {
    expect(parseAttestationSessionLine(`${ATTEST_SESSION_MARKER}{"refresh_token":"r"}`)).toBeNull();
    expect(parseAttestationSessionLine('noise')).toBeNull();
  });

  it('waits for a session split across chunks', async () => {
    const content = sessionLine();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(content.slice(0, 30)));
        controller.enqueue(new TextEncoder().encode(content.slice(30)));
        controller.close();
      },
    });

    const session = await waitForAttestationSession(stream);
    expect(session.access_token).toBe('access-1');
    expect(session.refresh_token).toBe('refresh-1');
    expect(session.device_id).toBe('device-1');
  });

  it('fails when the stream ends without a session', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('no session yet\n'));
        controller.close();
      },
    });

    await expect(waitForAttestationSession(stream)).rejects.toThrow(/exited before an attestation session/);
  });
});
