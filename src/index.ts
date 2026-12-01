#!/usr/bin/env bun
import { cac } from 'cac';
import { registerCommands } from './cli/commands';
import { logger, setQuiet, setVerbose } from './cli/ui';
import packageJson from '../package.json';

const cli = cac('ipusnas');
cli.usage('<command> [options]');
cli.option('--verbose', 'Enable verbose logging');
cli.option('--quiet', 'Suppress non-error output');
registerCommands(cli);
cli.example('ipusnas search "prabowo"');
cli.example('ipusnas download <book-id>');
cli.example('ipusnas register --force');

cli.help();
cli.version(packageJson.version);

// Set this before cli.parse(): command actions run during parse, and verbose
// must be active before a command spawns Frida or logs its first line.
setVerbose(process.argv.includes('--verbose'));
setQuiet(process.argv.includes('--quiet'));

try {
  const parsed = cli.parse();
  if (parsed.options.verbose) setVerbose(true);
  if (parsed.options.quiet) setQuiet(true);

  if (!cli.matchedCommand && !parsed.options.help && !parsed.options.version) {
    const command = parsed.args[0];
    if (command) {
      logger.error(`Unknown command: ${command}`);
      logger.hint('Run `ipusnas --help` to see available commands.');
      process.exitCode = 1;
    } else {
      cli.outputHelp();
    }
  }
} catch (err: unknown) {
  // cac throws synchronously for bad usage (unknown option, missing arg).
  logger.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
