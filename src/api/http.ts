/**
 * Fetch wrapper with a timeout and opt-in retries for idempotent requests.
 *
 * Mutating requests (borrow, return, login, refresh) are never retried
 * automatically; only GET/HEAD can opt into retries.
 */

export interface HttpOptions {
  timeoutMs?: number;
  /** Retry count for GET/HEAD only. */
  retries?: number;
  retryDelayMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_DELAY_MS = 250;

function isRetryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function describeTimeout(timeoutMs: number): string {
  return timeoutMs < 1000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1000)}s`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function httpFetch(
  input: string | URL | Request,
  init: RequestInit = {},
  options: HttpOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const method = (init.method || 'GET').toUpperCase();
  const idempotent = method === 'GET' || method === 'HEAD';
  const maxRetries = idempotent ? Math.max(0, options.retries ?? 0) : 0;

  for (let attempt = 0; ; attempt++) {
    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
      const response = await fetch(input, { ...init, signal });

      if (attempt < maxRetries && isRetryable(response.status)) {
        await sleep(retryDelayMs * (attempt + 1));
        continue;
      }
      return response;
    } catch (error) {
      if (attempt >= maxRetries) {
        if (isTimeout(error)) {
          const target = typeof input === 'string' ? input : input.toString();
          throw new Error(`Request timed out after ${describeTimeout(timeoutMs)} (${method} ${target})`);
        }
        throw error;
      }
      await sleep(retryDelayMs * (attempt + 1));
    }
  }
}
