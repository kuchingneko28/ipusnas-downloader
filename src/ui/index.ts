/**
 * Public UI surface.
 *
 * Keep this file as the single import point for commands and core modules.
 * `src/cli/ui.ts` re-exports it for backwards compatibility.
 */

import * as clack from '@clack/prompts';
import { isQuiet, isHuman, isInteractive } from './terminal';

export * from './terminal';
export * from './errors';
export * from './logger';
export * from './progress';
export * from './prompts';

/** Banner shown only for interactive human sessions. */
export function intro(title: string): void {
  if (isHuman() && isInteractive()) clack.intro(title);
}

/** Closing line; plain mode gets a normal line, quiet mode gets nothing. */
export function outro(message: string): void {
  if (isQuiet()) return;
  if (isHuman() && isInteractive()) {
    clack.outro(message);
    return;
  }
  process.stdout.write(message + '\n');
}
