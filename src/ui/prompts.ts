/** Clack prompt wrappers and cancellation handling. */

import * as clack from '@clack/prompts';
import { AppError, CancelledError } from './errors';
import { isInteractive, isJson } from './terminal';

export { CancelledError } from './errors';

function requireInteractive(action: string): void {
  if (!isInteractive() || isJson()) {
    throw new AppError(`${action} requires an interactive terminal.`, {
      hint: 'Pass the value as an argument or run in a terminal.',
      code: 'NOT_INTERACTIVE',
    });
  }
}

/**
 * Unwrap a clack prompt result. Clack returns a `CANCEL_SYMBOL` (a unique
 * symbol) on cancellation, so the result type is `T | typeof CANCEL_SYMBOL`;
 * `Exclude<…, symbol>` strips it so callers get the plain value type.
 */
export function handleCancel<T>(value: T): Exclude<T, symbol> {
  if (clack.isCancel(value)) {
    clack.cancel('Operation cancelled.');
    throw new CancelledError();
  }
  return value as Exclude<T, symbol>;
}

export interface TextPromptOptions {
  initialValue?: string;
  placeholder?: string;
  defaultValue?: string;
  validate?: (value: string | undefined) => string | Error | undefined;
}

export async function promptText(message: string, options: TextPromptOptions = {}): Promise<string> {
  requireInteractive('This prompt');
  return handleCancel(await clack.text({ message, ...options }));
}

export async function promptPassword(message: string): Promise<string> {
  requireInteractive('This prompt');
  return handleCancel(await clack.password({ message }));
}

export async function promptSelect<Value>(
  message: string,
  options: clack.Option<Value>[],
  initialValue?: Value,
): Promise<Value> {
  requireInteractive('This prompt');
  return handleCancel(await clack.select({ message, options, initialValue }));
}

export async function promptMultiselect<Value>(
  message: string,
  options: clack.Option<Value>[],
  settings: { required?: boolean; maxItems?: number } = {},
): Promise<Value[]> {
  requireInteractive('This prompt');
  return handleCancel(await clack.multiselect({ message, options, ...settings }));
}

export async function promptConfirm(message: string, initialValue = false): Promise<boolean> {
  requireInteractive('This prompt');
  return handleCancel(await clack.confirm({ message, initialValue }));
}
