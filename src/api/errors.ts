/**
 * Error message extraction from API responses.
 *
 * Response bodies are never embedded whole in errors or logs: auth/trust
 * responses can carry access tokens and DRM passwords, so only the server's
 * message field is surfaced.
 */

/** Server-provided message or error text from a parsed API body, else ''. */
export function extractApiError(body: Record<string, unknown>): string {
  const message = body.message ?? body.error;
  if (typeof message === 'string') return message;
  if (typeof message === 'object' && message !== null && 'message' in message) {
    const nested = (message as Record<string, unknown>).message;
    if (typeof nested === 'string') return nested;
  }
  return '';
}

/** Same, from a response whose body has not been consumed yet. */
export async function extractApiErrorText(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Record<string, unknown>;
    return extractApiError(body);
  } catch {
    // Body was not JSON — nothing to extract.
    return '';
  }
}
