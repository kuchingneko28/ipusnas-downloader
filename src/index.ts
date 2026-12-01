#!/usr/bin/env bun
import { cac } from 'cac';
import { registerCommands } from './cli/commands';
import { configureTerminal, logger, setQuiet, setVerbose } from './ui';
import packageJson from '../package.json';

const cli = cac('ipusnas');
cli.usage('<command> [options]');
cli.option('--verbose', 'Enable verbose logging');
cli.option('--quiet', 'Suppress non-error output');
cli.option('--json', 'Machine-readable JSON output');
cli.option('--non-interactive', 'Disable interactive prompts');
cli.option('--output <dir>', 'Directory for downloaded books');
registerCommands(cli);
cli.example('ipusnas search "prabowo"');
cli.example('ipusnas search "prabowo" --json');
cli.example('ipusnas download <book-id> --output ~/Books');
cli.example('ipusnas register --force');

cli.help();
cli.version(packageJson.version);

/** Read `--flag value` or `--flag=value` before cac runs command actions. */
function argvValue(flag: string): string | undefined {
  const equals = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  if (equals) return equals.slice(flag.length + 1);
  const index = process.argv.indexOf(flag);
  const value = index === -1 ? undefined : process.argv[index + 1];
  return value && !value.startsWith('-') ? value : undefined;
}

// Set this before cli.parse(): command actions run during parse, and verbose
// must be active before a command spawns Frida or logs its first line.
setVerbose(process.argv.includes('--verbose'));
setQuiet(process.argv.includes('--quiet'));
if (process.argv.includes('--json')) configureTerminal({ mode: 'json' });
if (process.argv.includes('--non-interactive')) configureTerminal({ interactive: false });
const outputDir = argvValue('--output');
if (outputDir) process.env.IPUSNAS_OUTPUT_DIR = outputDir;

try {
  const parsed = cli.parse();
  if (parsed.options.verbose) setVerbose(true);
  if (parsed.options.quiet) setQuiet(true);
  if (parsed.options.json) configureTerminal({ mode: 'json' });
  if (parsed.options.nonInteractive) configureTerminal({ interactive: false });
  if (typeof parsed.options.output === 'string') {
    process.env.IPUSNAS_OUTPUT_DIR = parsed.options.output;
  }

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
