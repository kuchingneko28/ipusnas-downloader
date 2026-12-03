import type { CAC } from 'cac';
import { jwtExpiresAt, loginUser } from '../../api/auth';
import { clearUserSession, getSession } from '../../core/session';
import type { LoginOptions } from '../../core/types';
import {
  AppError,
  isInteractive,
  isJson,
  logger,
  promptPassword,
  promptText,
  spinner,
  withSpinner,
} from '../../ui';
import { runCommand } from '../run-command';

/** Canonical auth wording, shared so prompts and errors read consistently. */
const AUTH_MESSAGE = {
  loggedOut: 'Logged out',
  authRequired: 'Authentication required',
  authNeedsBoth: 'Email and password are both required',
} as const;

interface LoginResult {
  email: string;
  user: { id: string; name?: string; email?: string };
}

async function promptLogin(initialEmail?: string): Promise<{ email: string; password: string }> {
  const email = await promptText('Email', { initialValue: initialEmail });
  const password = await promptPassword('Password');
  return { email, password };
}

async function loginCommand(email?: string, password?: string): Promise<LoginResult> {
  let resolvedEmail = email || process.env.IPUSNAS_EMAIL;
  let resolvedPassword = password || process.env.IPUSNAS_PASSWORD;

  if (!resolvedEmail || !resolvedPassword) {
    if (!isInteractive() || isJson()) {
      throw new AppError(AUTH_MESSAGE.authNeedsBoth, {
        hint: 'Pass --email/--password or set IPUSNAS_EMAIL and IPUSNAS_PASSWORD.',
        code: 'CREDENTIALS_REQUIRED',
      });
    }
    const credentials = await promptLogin(resolvedEmail);
    resolvedEmail = credentials.email;
    resolvedPassword = credentials.password;
  }

  if (!resolvedEmail || !resolvedPassword) throw new AppError(AUTH_MESSAGE.authNeedsBoth);

  const user = await withSpinner(
    'Logging in...',
    () => loginUser(resolvedEmail, resolvedPassword),
    'Logged in',
  );
  return {
    email: resolvedEmail,
    user: { id: user.id, name: user.name, email: user.email },
  };
}

/** Unknown-format tokens are treated as usable; JWT expiry is checked when present. */
function isUsableToken(token: string | undefined): boolean {
  if (!token) return false;
  const expiresAt = jwtExpiresAt(token);
  return !expiresAt || Date.now() < expiresAt.getTime();
}

/**
 * Ensure a usable user session, logging in from the saved session,
 * `IPUSNAS_EMAIL`/`IPUSNAS_PASSWORD`, or an interactive prompt.
 */
export async function ensureLogin(): Promise<void> {
  const session = getSession();
  // An expired access token is fine when the client can refresh it.
  if (isUsableToken(session?.userToken) || isUsableToken(session?.user?.refresh_token)) return;

  if (process.env.IPUSNAS_EMAIL && process.env.IPUSNAS_PASSWORD) {
    const progress = spinner();
    progress.start('Auto-logging in...');
    try {
      await loginUser();
      progress.stop('Logged in');
      return;
    } catch {
      // A failed speculative login is not fatal; fall through to the prompt.
      progress.stop();
    }
  }

  if (!isInteractive() || isJson()) {
    throw new AppError(AUTH_MESSAGE.authRequired, {
      hint: 'Run `ipusnas login` or set IPUSNAS_EMAIL and IPUSNAS_PASSWORD.',
      code: 'AUTH_REQUIRED',
    });
  }

  logger.warn(AUTH_MESSAGE.authRequired);
  await loginCommand();
}

/** Clear the saved user session; device registration is kept. */
function logoutCommand(): { status: 'logged-out' } {
  clearUserSession();
  logger.success(AUTH_MESSAGE.loggedOut);
  return { status: 'logged-out' };
}

export function register(cli: CAC): void {
  cli
    .command('login', 'Login to iPusnas')
    .option('-e, --email <email>', 'Account email')
    .option('-p, --password <password>', 'Account password')
    .example('ipusnas login')
    .example('ipusnas login --email me@example.com')
    .action(async (options: LoginOptions) => {
      await runCommand('Login', () => loginCommand(options.email, options.password));
    });

  cli.command('logout', 'Clear the saved user session').action(async () => {
    await runCommand('Logout', async () => logoutCommand());
  });
}
