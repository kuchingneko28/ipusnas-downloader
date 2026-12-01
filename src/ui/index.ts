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
export * from './render';

/** Banner shown only for interactive human sessions. */
export function intro(title: string): void {
  if (isHuman() && isInteractive()) clack.intro(title);
}

/** Closing line; shown only for interactive sessions. */
export function outro(message: string): void {
  if (isQuiet() || !isHuman() || !isInteractive()) return;
  clack.outro(message);
}
