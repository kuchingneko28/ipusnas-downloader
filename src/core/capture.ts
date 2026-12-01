/**
 * Parsing helpers for the machine-readable lines emitted by the bundled Frida
 * scripts.
 *
 *  - `[attest-session]` access/refresh token + device id from the app
 *  - `[drm-capture]`    PP2 payload + attestation JWT (for downloading a key)
 *
 * Both let the CLI reuse what the app produced without driving its UI.
 */

export const CAPTURE_MARKER = '[drm-capture] ';
export const ATTEST_SESSION_MARKER = '[attest-session] ';

export interface DrmCapture {
  payload: string;
  token: string;
}

export interface AttestationSession {
  access_token: string;
  refresh_token: string;
  device_id: string;
}

function parseMarkedJson(line: string, marker: string): Record<string, unknown> | null {
  const markerIndex = line.indexOf(marker);
  if (markerIndex === -1) return null;
  try {
    const parsed = JSON.parse(line.slice(markerIndex + marker.length).trim()) as unknown;
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Parse one log line; returns null for anything that is not a valid capture. */
export function parseCaptureLine(line: string): DrmCapture | null {
  const parsed = parseMarkedJson(line, CAPTURE_MARKER);
  if (!parsed) return null;
  if (typeof parsed.payload !== 'string' || !parsed.payload.startsWith('PP2.')) return null;
  if (typeof parsed.token !== 'string' || parsed.token.length === 0) return null;
  return { payload: parsed.payload, token: parsed.token };
}

export function parseAttestationSessionLine(line: string): AttestationSession | null {
  const parsed = parseMarkedJson(line, ATTEST_SESSION_MARKER);
  if (!parsed) return null;
  if (typeof parsed.access_token !== 'string' || parsed.access_token.length === 0) return null;
  return {
    access_token: parsed.access_token,
    refresh_token: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : '',
    device_id: typeof parsed.device_id === 'string' ? parsed.device_id : '',
  };
}

function latestParsed<T>(logText: string, parse: (line: string) => T | null): T | null {
  const lines = logText.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const parsed = parse(lines[index]);
    if (parsed) return parsed;
  }
  return null;
}

/** Return the last DRM capture in a complete log, or null. */
export function latestCapture(logText: string): DrmCapture | null {
  return latestParsed(logText, parseCaptureLine);
}

export interface LineWaitOptions {
  /** Called for every completed line, e.g. to surface Frida's own messages. */
  onLine?: (line: string) => void;
  /** Abort after this many milliseconds. Defaults to 5 minutes. */
  timeoutMs?: number;
  /** Human-readable subject for timeout/exit errors, e.g. "a DRM key". */
  description?: string;
}

async function waitForParsedLine<T>(
  stream: ReadableStream<Uint8Array>,
  parse: (line: string) => T | null,
  options: LineWaitOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const description = options.description ?? 'a capture';
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}.`)), timeoutMs);
    timer.unref?.();
  });

  const readLoop = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`Frida exited before ${description} was produced.`);
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        options.onLine?.(line);
        const parsed = parse(line);
        if (parsed) return parsed;
        newline = buffer.indexOf('\n');
      }
    }
  })();

  try {
    return await Promise.race([readLoop, timeout]);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Consume a frida CLI stdout stream until a DRM capture appears. */
export function waitForCapture(
  stream: ReadableStream<Uint8Array>,
  options: LineWaitOptions = {},
): Promise<DrmCapture> {
  return waitForParsedLine(stream, parseCaptureLine, options);
}

/** Consume a frida CLI stdout stream until a completed key-swap session appears. */
export function waitForAttestationSession(
  stream: ReadableStream<Uint8Array>,
  options: LineWaitOptions = {},
): Promise<AttestationSession> {
  return waitForParsedLine(stream, parseAttestationSessionLine, options);
}
