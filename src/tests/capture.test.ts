import { describe, expect, it } from 'bun:test';
import {
  ATTEST_SESSION_MARKER,
  CAPTURE_MARKER,
  latestCapture,
  parseAttestationSessionLine,
  parseCaptureLine,
  waitForAttestationSession,
  waitForCapture,
} from '../core/capture';

function captureLine(payload = 'PP2.payload', token = 'token-123'): string {
  return `[frida] some noise\n${CAPTURE_MARKER}${JSON.stringify({ payload, token })}\n`;
}

describe('capture parsing', () => {
  it('parses a capture line with surrounding log output', () => {
    const capture = parseCaptureLine(captureLine().trim().split('\n')[1]);
    expect(capture).toEqual({ payload: 'PP2.payload', token: 'token-123' });
  });

  it('rejects non-PP2 payloads and missing tokens', () => {
    expect(parseCaptureLine(`${CAPTURE_MARKER}{"payload":"raw","token":"t"}`)).toBeNull();
    expect(parseCaptureLine(`${CAPTURE_MARKER}{"payload":"PP2.x"}`)).toBeNull();
    expect(parseCaptureLine('plain log line')).toBeNull();
    expect(parseCaptureLine(`${CAPTURE_MARKER}not-json`)).toBeNull();
  });

  it('returns the newest capture from a log', () => {
    const log = `${captureLine('PP2.old', 'old-token')}${captureLine('PP2.new', 'new-token')}`;
    expect(latestCapture(log)).toEqual({ payload: 'PP2.new', token: 'new-token' });
    expect(latestCapture('no captures here')).toBeNull();
  });

  it('waits for a capture split across stream chunks', async () => {
    const content = captureLine('PP2.streamed', 'stream-token');
    const chunks = [content.slice(0, 20), content.slice(20, 60), content.slice(60)];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });

    const seen: string[] = [];
    const capture = await waitForCapture(stream, { onLine: (line) => seen.push(line) });
    expect(capture).toEqual({ payload: 'PP2.streamed', token: 'stream-token' });
    expect(seen.length).toBe(2);
  });

  it('fails when the stream ends without a capture', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('no capture yet\n'));
        controller.close();
      },
    });

    await expect(waitForCapture(stream)).rejects.toThrow(/exited before a capture/);
  });
});

describe('attestation session parsing', () => {
  function sessionLine(): string {
    return `${ATTEST_SESSION_MARKER}${JSON.stringify({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      device_id: 'device-1',
    })}\n`;
  }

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
});
