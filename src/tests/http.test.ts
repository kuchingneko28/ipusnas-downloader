import { afterEach, describe, expect, it, mock } from 'bun:test';
import { httpFetch } from '../api/http';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('httpFetch', () => {
  it('retries idempotent requests once', async () => {
    let calls = 0;
    globalThis.fetch = mock(async () => {
      calls += 1;
      return calls === 1 ? new Response('busy', { status: 503 }) : new Response('ok');
    }) as unknown as typeof fetch;

    const response = await httpFetch('https://example.test', {}, { retries: 1, retryDelayMs: 0 });

    expect(response.status).toBe(200);
    expect(calls).toBe(2);
  });

  it('does not retry mutating requests', async () => {
    let calls = 0;
    globalThis.fetch = mock(async () => {
      calls += 1;
      return new Response('busy', { status: 503 });
    }) as unknown as typeof fetch;

    const response = await httpFetch(
      'https://example.test',
      { method: 'POST' },
      { retries: 1, retryDelayMs: 0 },
    );

    expect(response.status).toBe(503);
    expect(calls).toBe(1);
  });

  it('turns a timeout into a clear error', async () => {
    globalThis.fetch = mock(
      async (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    ) as unknown as typeof fetch;

    await expect(httpFetch('https://example.test', {}, { timeoutMs: 10 })).rejects.toThrow(
      /timed out after 10ms/,
    );
  });
});
