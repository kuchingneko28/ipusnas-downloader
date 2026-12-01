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
  stack?: string;
}

export function describeError(error: unknown): ErrorDetails {
  if (error instanceof Error) {
    return {
      message: error.message || error.name,
      hint: error instanceof AppError ? error.hint : undefined,
      stack: error.stack,
    };
  }
  return { message: String(error) };
}
