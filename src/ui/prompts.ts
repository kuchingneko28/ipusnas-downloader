/** All clack prompt usage lives here. */

import * as clack from '@clack/prompts';
import { AppError, CancelledError } from './errors';
import { isInteractive, isJson } from './terminal';

function requireInteractive(action: string): void {
  if (!isInteractive() || isJson()) {
    throw new AppError(`${action} requires an interactive terminal.`, {
      hint: 'Pass the value as an argument or run in a terminal.',
      code: 'NOT_INTERACTIVE',
    });
  }
}

function ensureValue<T>(value: T | symbol): T {
  if (clack.isCancel(value)) throw new CancelledError();
  return value as T;
}

export async function promptText(message: string, initialValue?: string): Promise<string> {
  requireInteractive('This prompt');
  return ensureValue(await clack.text({ message, initialValue }));
}

export async function promptPassword(message: string): Promise<string> {
  requireInteractive('This prompt');
  return ensureValue(await clack.password({ message }));
}

export async function promptSelect<Value>(
  message: string,
  options: clack.Option<Value>[],
): Promise<Value> {
  requireInteractive('This prompt');
  return ensureValue(await clack.select({ message, options }));
}
