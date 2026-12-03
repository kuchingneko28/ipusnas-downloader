import type { CAC } from 'cac';
import fs from 'node:fs';
import { isJwtExpired, jwtExpiresAt } from '../../api/auth';
import { checkFridaServer } from '../../core/frida';
import { getConfigPath, getSession } from '../../core/session';
import { maskEmail } from '../../utils/format';
import { getQpdfCommand, isQpdfAvailable } from '../../utils/qpdf';
import { AppError, isJson, logger, style } from '../../ui';
import { runCommand } from '../run-command';

const log = logger.scope('doctor');

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'missing';
  detail: string;
}

export interface DoctorResult {
  healthy: boolean;
  configPath: string;
  checks: DoctorCheck[];
}

function describeToken(token: string | undefined, canRefresh: boolean): { label: string; healthy: boolean } {
  if (!token) return { label: 'Missing (run `ipusnas register`)', healthy: false };

  const expiresAt = jwtExpiresAt(token);
  const expiry = expiresAt ? expiresAt.toISOString().slice(0, 10) : 'unknown';
  if (!isJwtExpired(token)) return { label: `OK (expires ${expiry})`, healthy: true };

  return canRefresh
    ? { label: `Expired ${expiry} (refreshes on next request)`, healthy: true }
    : { label: `Expired ${expiry} (run \`ipusnas register --force\`)`, healthy: false };
}

function describeUserSession(
  token: string | undefined,
  refreshToken: string | undefined,
  email: string | undefined,
): { status: DoctorCheck['status']; detail: string; healthy: boolean } {
  if (!token) {
    return { status: 'missing', detail: 'Missing (run `ipusnas login`)', healthy: false };
  }

  const expiresAt = jwtExpiresAt(token);
  const expiry = expiresAt ? expiresAt.toISOString().slice(0, 10) : 'unknown';
  // Opaque legacy tokens have no expiry claim; treat them as usable.
  if (!expiresAt || Date.now() < expiresAt.getTime()) {
    return { status: 'ok', detail: `OK (${maskEmail(email)}, expires ${expiry})`, healthy: true };
  }

  return refreshToken && !isJwtExpired(refreshToken)
    ? { status: 'warn', detail: `Expired ${expiry} (refreshes on next request)`, healthy: true }
    : { status: 'missing', detail: `Expired ${expiry} (run \`ipusnas login\`)`, healthy: false };
}

function describeConfigFile(configPath: string): string {
  if (!fs.existsSync(configPath)) return `${configPath} (not created)`;

  if (process.platform === 'win32') return configPath;
  const mode = fs.statSync(configPath).mode & 0o777;
  const openToOthers = (mode & 0o077) !== 0;
  return openToOthers ? `${configPath} (mode ${mode.toString(8)} — chmod 600 recommended)` : configPath;
}

async function doctorCommand(): Promise<DoctorResult> {
  const session = getSession();
  const hasKey = !!session?.privatePem && !!session?.publicJwk;
  const token = describeToken(session?.attestationToken, !!session?.attestationRefreshToken);
  const user = describeUserSession(session?.userToken, session?.user?.refresh_token, session?.email);
  const qpdfOk = isQpdfAvailable();
  const qpdfPath = getQpdfCommand();
  const frida = Bun.which('frida');
  let fridaServer: DoctorCheck['status'] = 'warn';
  let fridaServerDetail = 'Not checked';
  if (frida) {
    try {
      await checkFridaServer();
      fridaServer = 'ok';
      fridaServerDetail = 'OK';
    } catch (error: unknown) {
      fridaServerDetail = `Not running (${(error as Error).message})`;
    }
  } else {
    fridaServerDetail = 'Missing (install frida-tools)';
  }
  const configPath = getConfigPath();
  const configDetail = describeConfigFile(configPath);
  const configStatus = configDetail.includes('not created')
    ? 'missing'
    : configDetail.includes('chmod 600')
      ? 'warn'
      : 'ok';
  const attestationStatus = !token.healthy
    ? 'missing'
    : isJwtExpired(session?.attestationToken || '')
      ? 'warn'
      : 'ok';

  const checks: DoctorCheck[] = [
    { name: 'Config', status: configStatus, detail: configDetail },
    {
      name: 'Device PoP key',
      status: hasKey ? 'ok' : 'missing',
      detail: hasKey ? `OK (${session?.deviceId || 'unknown'})` : 'Missing (run `ipusnas register`)',
    },
    { name: 'Attestation', status: attestationStatus, detail: token.label },
    {
      name: 'User session',
      status: user.status,
      detail: user.detail,
    },
    {
      name: 'QPDF',
      status: qpdfOk ? 'ok' : 'missing',
      detail: qpdfOk ? `OK (${qpdfPath})` : `Missing (${qpdfPath})`,
    },
    {
      name: 'Frida CLI',
      status: frida ? 'ok' : 'warn',
      detail: frida ? `OK (${frida})` : 'Missing (only needed for `register`)',
    },
    {
      name: 'Frida server',
      status: fridaServer,
      detail: fridaServerDetail,
    },
  ];

  if (!isJson()) {
    logger.step('System');
    for (const check of checks) {
      const color = check.status === 'ok' ? style.green : check.status === 'warn' ? style.yellow : style.red;
      logger.kv(check.name, color(check.detail));
    }
  }

  if (session) {
    log.debug(`attestation refresh: ${session.attestationRefreshToken ? 'present' : 'none'}`);
    log.debug(`client key: ${session.privatePem ? 'present' : 'none'}`);
  }

  return {
    healthy: hasKey && user.healthy && qpdfOk && token.healthy,
    configPath,
    checks,
  };
}

export function register(cli: CAC): void {
  cli
    .command('doctor', 'Check session, attestation, config, frida, and qpdf health')
    .example('ipusnas doctor --verbose')
    .example('ipusnas doctor --json')
    .action(async () => {
      await runCommand('Doctor', async () => {
        const result = await doctorCommand();
        if (!result.healthy) {
          if (isJson()) {
            process.exitCode = 1;
            return result;
          }
          throw new AppError('Doctor found problems.', {
            hint: 'Fix the items marked Missing or Expired above.',
          });
        }
        return result;
      });
    });
}
