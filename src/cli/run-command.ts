import {
  describeError,
  hintForError,
  intro,
  isCancelled,
  isJson,
  isVerbose,
  logger,
  outro,
  printJson,
  redact,
} from '../ui';

/** Keep only application frames, so `--verbose` stays readable. */
function appStackFrames(stack: string): string[] {
  return stack
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.includes('/src/') && !line.includes('/node_modules/'))
    .slice(0, 8);
}

/**
 * Standard command envelope: title banner, handler, closing line. Any failure
 * is caught here so every command exits with a friendly message instead of an
 * unhandled rejection (cac never awaits the action promise).
 *
 * A handler may return a result. In `--json` mode that result is printed to
 * stdout once, after all diagnostics have gone to stderr.
 */
export async function runCommand(name: string, handler: () => Promise<unknown>): Promise<void> {
  intro(name);
  try {
    const result = await handler();
    if (isJson() && result !== undefined) printJson(result);
  } catch (err: unknown) {
    const details = describeError(err);
    const hint = details.hint ?? hintForError(details.message);

    if (isCancelled(err)) {
      if (isJson()) printJson({ error: { message: 'Cancelled.', code: 'CANCELLED' } });
      outro('Cancelled.');
      process.exitCode = 130;
      return;
    }

    if (isJson()) {
      printJson({
        error: {
          message: redact(details.message),
          hint: hint ? redact(hint) : null,
          code: details.code ?? null,
        },
      });
    }
    logger.error(details.message);
    if (hint) logger.hint(hint);
    if (isVerbose() && details.stack && !hint && !details.code) {
      const frames = appStackFrames(details.stack);
      if (frames.length > 0) logger.debug(`stack trace:\n${frames.map((frame) => `  ${frame}`).join('\n')}`);
    }
    outro('Failed.');
    process.exitCode = 1;
    return;
  }

  const failed = typeof process.exitCode === 'number' && process.exitCode !== 0;
  outro(failed ? 'Stopped.' : 'Done.');
}
