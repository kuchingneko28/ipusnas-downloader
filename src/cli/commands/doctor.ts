import type { CAC } from 'cac';
import { isJwtExpired } from '../../api/auth';
import { getSession } from '../../core/config';
import { findQpdf, isQpdfAvailable } from '../../utils/qpdf';
import { logger } from '../ui';
import { runCommand } from './run';

const log = logger.scope('doctor');

async function doctorCommand(): Promise<void> {
  const session = getSession();
  const hasKey = !!session?.privatePem && !!session?.publicJwk;
  const token = session?.attestationToken;
  const tokenState = !token
    ? 'Missing'
    : isJwtExpired(token)
      ? 'Expired (refreshes on next request)'
      : 'OK';
  const hasUser = !!session?.userToken;
  const qpdfOk = isQpdfAvailable();
  const qpdfPath = findQpdf();

  logger.step('System');
  logger.kv('Device PoP key', hasKey ? `OK (${session?.deviceId || 'unknown'})` : 'Missing');
  logger.kv('Attestation', tokenState);
  logger.kv('User session', hasUser ? `OK (${session?.email || 'unknown'})` : 'Missing');
  logger.kv('QPDF', qpdfOk ? `OK (${qpdfPath})` : `Missing (${qpdfPath})`);

  if (session) {
    log.debug(`attestation refresh: ${session.attestationRefreshToken ? 'present' : 'none'}`);
    log.debug(`client key: ${session.privatePem ? 'present' : 'none'}`);
  }
}

export function register(cli: CAC): void {
  cli
    .command('doctor', 'Check session, attestation, and qpdf health')
    .example('ipusnas doctor --verbose')
    .action(async () => {
      await runCommand('Doctor', false, doctorCommand);
    });
}
