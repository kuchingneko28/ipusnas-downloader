import { loginUser } from '../../api/auth';
import { getSession } from '../../core/config';
import {
  describeError,
  intro,
  isCancelled,
  isJson,
  isVerbose,
  logger,
  outro,
  printJson,
  withSpinner,
} from '../../ui';

/**
 * Standard command envelope: title banner, optional login gate, then the
 * handler, then a closing line. Any failure in the handler is caught here so
 * every command exits with a friendly message instead of an unhandled
 * rejection (cac never awaits the action promise).
 *
 * A handler may return a result. In `--json` mode that result is printed to
 * stdout once, after all diagnostics have gone to stderr.
 */
export async function runCommand(
  name: string,
  needsLogin: boolean,
  handler: () => Promise<unknown>,
): Promise<void> {
  intro(name);
  try {
    if (needsLogin) await ensureLogin();
    const result = await handler();
    if (isJson() && result !== undefined) printJson(result);
  } catch (err: unknown) {
    const details = describeError(err);

    if (isCancelled(err)) {
      if (isJson()) printJson({ error: { message: 'Cancelled.', code: 'CANCELLED' } });
      outro('Cancelled.');
      process.exitCode = 130;
      return;
    }

    if (isJson()) printJson({ error: { message: details.message, hint: details.hint ?? null } });
    logger.error(details.message);
    if (details.hint) logger.hint(details.hint);
    if (isVerbose() && details.stack) logger.debug(details.stack);
    outro('Failed.');
    process.exitCode = 1;
    return;
  }

  const failed = typeof process.exitCode === 'number' && process.exitCode !== 0;
  outro(failed ? 'Stopped.' : 'Done.');
}

async function ensureLogin(): Promise<void> {
  if (getSession()?.userToken) return;

  if (process.env.IPUSNAS_EMAIL && process.env.IPUSNAS_PASSWORD) {
    try {
      await withSpinner('Auto-logging in...', () => loginUser());
      return;
    } catch {
      // Fall through to the interactive login.
    }
  }

  // Dynamic import avoids a static cycle: login.ts must not depend on run.ts.
  const { loginCommand } = await import('./login');
  await loginCommand();
}
