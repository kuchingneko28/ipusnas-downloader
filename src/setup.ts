#!/usr/bin/env bun
/**
 * iPusnas Setup — install dependencies, fetch qpdf, and build the binary.
 *
 * Run with `bun run setup` (the package script points here). Keeping this as a
 * standalone script matches the other downloaders and leaves the CLI surface
 * focused on downloading.
 */

import { $ } from 'bun';
import { installQpdf } from './utils/qpdf';
import { logger } from './ui/logger';

async function main(): Promise<void> {
  logger.step('Installing dependencies…');
  await $`bun install`;

  const qpdfInstalled = await installQpdf();
  if (!qpdfInstalled) {
    logger.error('qpdf setup failed. Install qpdf manually or set QPDF_PATH.');
    process.exit(1);
  }

  logger.step('Building project…');
  await $`bun run build`;
  logger.success('Setup complete — binary written to bin/ipusnas.');
}

main().catch((error: unknown) => {
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
