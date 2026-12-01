import type { CAC } from 'cac';
import { loginUser } from '../../api/auth';
import { promptPassword, promptText, withSpinner } from '../../ui';
import { runCommand } from './run';

export interface LoginResult {
  email: string;
  user: { id: string; name?: string; email?: string };
}

interface LoginOptions {
  email?: string;
  password?: string;
}

export async function loginCommand(email?: string, password?: string): Promise<LoginResult> {
  const resolvedEmail = email || process.env.IPUSNAS_EMAIL || (await promptText('Email'));
  const resolvedPassword = password || process.env.IPUSNAS_PASSWORD || (await promptPassword('Password'));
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

export function register(cli: CAC): void {
  cli
    .command('login', 'Login to iPusnas')
    .option('--email <email>', 'Email')
    .option('--password <password>', 'Password')
    .example('ipusnas login --email me@example.com')
    .action(async (options: LoginOptions) => {
      await runCommand('Login', false, () => loginCommand(options.email, options.password));
    });
}
