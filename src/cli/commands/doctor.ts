import type { CAC } from 'cac';
import fs from 'node:fs';
import { isJwtExpired, jwtExpiresAt } from '../../api/auth';
import { getConfigPath, getSession } from '../../core/config';
import { maskEmail } from '../../utils/format';
import { findQpdf, isQpdfAvailable } from '../../utils/qpdf';
import { AppError, logger } from '../ui';
import { runCommand } from './run';

const log = logger.scope('doctor');

function describeToken(token: string | undefined, canRefresh: boolean): { label: string; healthy: boolean } {
  if (!token) return { label: 'Missing (run `ipusnas register`)', healthy: false };

  const expiresAt = jwtExpiresAt(token);
  const expiry = expiresAt ? expiresAt.toISOString().slice(0, 10) : 'unknown';
  if (!isJwtExpired(token)) return { label: `OK (expires ${expiry})`, healthy: true };

  return canRefresh
    ? { label: `Expired ${expiry} (refreshes on next request)`, healthy: true }
    : { label: `Expired ${expiry} (run \`ipusnas register --force\`)`, healthy: false };
}

function describeConfigFile(configPath: string): string {
  if (!fs.existsSync(configPath)) return `${configPath} (not created)`;

  if (process.platform === 'win32') return configPath;
  const mode = fs.statSync(configPath).mode & 0o777;
  const openToOthers = (mode & 0o077) !== 0;
  return openToOthers ? `${configPath} (mode ${mode.toString(8)} — chmod 600 recommended)` : configPath;
}

async function doctorCommand(): Promise<boolean> {
  const session = getSession();
  const hasKey = !!session?.privatePem && !!session?.publicJwk;
  const token = describeToken(session?.attestationToken, !!session?.attestationRefreshToken);
  const hasUser = !!session?.userToken;
  const qpdfOk = isQpdfAvailable();
  const qpdfPath = findQpdf();
  const frida = Bun.which('frida');
  const configPath = getConfigPath();

  logger.step('System');
  logger.kv('Config', describeConfigFile(configPath));
  logger.kv('Device PoP key', hasKey ? `OK (${session?.deviceId || 'unknown'})` : 'Missing (run `ipusnas register`)');
  logger.kv('Attestation', token.label);
  logger.kv('User session', hasUser ? `OK (${maskEmail(session?.email)})` : 'Missing (run `ipusnas login`)');
  logger.kv('QPDF', qpdfOk ? `OK (${qpdfPath})` : `Missing (${qpdfPath})`);
  logger.kv('Frida CLI', frida ? `OK (${frida})` : 'Missing (only needed for `register`)');

  if (session) {
    log.debug(`attestation refresh: ${session.attestationRefreshToken ? 'present' : 'none'}`);
    log.debug(`client key: ${session.privatePem ? 'present' : 'none'}`);
  }

  return hasKey && hasUser && qpdfOk && token.healthy;
}

export function register(cli: CAC): void {
  cli
    .command('doctor', 'Check session, attestation, and qpdf health')
    .example('ipusnas doctor --verbose')
    .action(async () => {
      await runCommand('Doctor', false, async () => {
        const healthy = await doctorCommand();
        if (!healthy) {
          throw new AppError('Doctor found problems.', {
            hint: 'Fix the items marked Missing or Expired above.',
          });
        }
      });
    });
}
