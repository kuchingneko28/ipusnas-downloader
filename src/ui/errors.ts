/** Errors that carry a user-facing hint instead of just a message. */

export interface AppErrorOptions {
  hint?: string;
  code?: string;
  cause?: unknown;
}

export class AppError extends Error {
  readonly hint?: string;
  readonly code: string;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.hint = options.hint;
    this.code = options.code ?? 'APP_ERROR';
  }
}

export class CancelledError extends Error {
  readonly code = 'CANCELLED';

  constructor(message = 'Cancelled.') {
    super(message);
    this.name = 'CancelledError';
  }
}

export function isCancelled(error: unknown): error is CancelledError {
  return error instanceof CancelledError || (error as { code?: string })?.code === 'CANCELLED';
}

export interface ErrorDetails {
  message: string;
  hint?: string;
  code?: string;
  stack?: string;
}

export function describeError(error: unknown): ErrorDetails {
  if (error instanceof Error) {
    return {
      message: error.message || error.name,
      hint: error instanceof AppError ? error.hint : undefined,
      code: (error as { code?: string }).code,
      stack: error.stack,
    };
  }
  return { message: String(error) };
}

/** Friendly, actionable hints for common backend/network failures. */
const ERROR_HINTS: ReadonlyArray<{ match: RegExp; hint: string }> = [
  {
    match: /copy tidak tersedia|no copies? available/i,
    hint: 'No copies are available right now. Try again later or choose another title.',
  },
  {
    match: /sudah dipinjam|already borrowed/i,
    hint: 'This book is already on your shelf — run `ipusnas shelf` to download it.',
  },
  {
    match: /tidak dipinjam|not borrowed/i,
    hint: 'This book is not borrowed. Borrow it before downloading.',
  },
  {
    match: /unauthorized|\b401\b/i,
    hint: 'Your session expired. Run `ipusnas login` and try again.',
  },
  {
    match: /device attestation|pop key/i,
    hint: 'Run `ipusnas register --force` to refresh device registration.',
  },
  {
    match: /cannot reach the frida server|frida server did not respond|frida-server/i,
    hint: 'Start frida-server on the device, then run `ipusnas register --force` again.',
  },
  {
    match: /need gadget|failed to spawn/i,
    hint: 'Start frida-server as root on the device, then run `ipusnas register --force` again.',
  },
  {
    match: /timed out waiting for an attestation token|frida exited before an attestation token/i,
    hint: 'The app did not produce a token in time. Retry with `ipusnas register --force --timeout 120`; make sure the app is signed in and Play Integrity passes.',
  },
  {
    match:
      /no android device|unable to find a device|no devices?|device offline|device unauthorized|adb did not respond/i,
    hint: 'Connect the Android device, enable USB debugging, and authorize this computer.',
  },
  {
    match: /request timed out/i,
    hint: 'The server did not respond in time. Check your connection and try again.',
  },
  {
    match: /fetch failed|network error/i,
    hint: 'Could not reach iPusnas. Check your connection and try again.',
  },
];

/** Fill in a hint when the error message is one of the known backend cases. */
export function hintForError(message: string): string | undefined {
  return ERROR_HINTS.find((entry) => entry.match.test(message))?.hint;
}
