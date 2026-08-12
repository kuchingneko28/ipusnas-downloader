import type { CAC } from 'cac';
import { getSession } from '../../core/config';
import { findQpdf, isQpdfAvailable } from '../../utils/qpdf';
import { logger } from '../ui';
import { runCommand } from './run';

async function doctorCommand(): Promise<void> {
  const session = getSession();
  const hasPop = !!session?.privatePem && !!session?.attestationToken;
  const hasUser = !!session?.userToken;
  const qpdfOk = isQpdfAvailable();
  const qpdfPath = findQpdf();

  logger.info(`Device PoP Key : ${hasPop ? 'OK' : 'Missing'} (${session?.deviceId || 'not registered'})`);
  logger.info(`User Session   : ${hasUser ? 'OK' : 'Missing'} (${session?.email || 'no email'})`);
  logger.info(`QPDF Binary    : ${qpdfOk ? 'OK' : 'Missing'} (${qpdfPath})`);

  if (session) {
    logger.debug(`  privatePem        : ${session.privatePem ? 'present' : 'none'}`);
    logger.debug(`  attestationToken  : ${session.attestationToken ? 'present' : 'none'}`);
    logger.debug(`  attestRefreshToken: ${session.attestationRefreshToken ? 'present' : 'none'}`);
    logger.debug(`  userToken         : ${session.userToken ? 'present' : 'none'}`);
    logger.debug(`  deviceId          : ${session.deviceId}`);
  }
}

export function register(cli: CAC): void {
  cli.command('doctor', 'System health check').action(async () => {
    await runCommand('Doctor', false, doctorCommand);
  });
}
