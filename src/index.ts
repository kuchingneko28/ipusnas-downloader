#!/usr/bin/env bun
import { cac } from 'cac';
import { registerCommands } from './cli/commands';
import { configureTerminal, isJson, logger, printJson, setQuiet, setVerbose } from './ui';
import packageJson from '../package.json';

const cli = cac('ipusnas');
cli.usage('<command> [options]');
cli.option('--verbose', 'Enable verbose logging');
cli.option('--quiet', 'Only show warnings and errors');
cli.option('--json', 'Machine-readable JSON output');
cli.option('--non-interactive', 'Disable interactive prompts');
cli.option('--output <dir>', 'Directory for downloaded books');
cli.option('--folder', 'Put each book in its own folder');
cli.option('--metadata', 'Write an info.json next to each book');
registerCommands(cli);
cli.example('ipusnas search "prabowo"');
cli.example('ipusnas search "prabowo" --json');
cli.example('ipusnas download <book-id> --output ~/Books');
cli.example('ipusnas register --force');

cli.help();
cli.version(packageJson.version);

interface GlobalOptions {
  verbose?: boolean;
  quiet?: boolean;
  json?: boolean;
  nonInteractive?: boolean;
  output?: string;
  folder?: boolean;
  metadata?: boolean;
  help?: boolean;
  version?: boolean;
}

interface ParsedCli {
  args: string[];
  options: GlobalOptions;
}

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
if (process.argv.includes('--folder')) process.env.IPUSNAS_FOLDER = '1';
if (process.argv.includes('--metadata')) process.env.IPUSNAS_METADATA = '1';
const outputDir = argvValue('--output');
if (outputDir) process.env.IPUSNAS_OUTPUT_DIR = outputDir;

try {
  const parsed = cli.parse() as ParsedCli;
  if (parsed.options.verbose) setVerbose(true);
  if (parsed.options.quiet) setQuiet(true);
  if (parsed.options.json) configureTerminal({ mode: 'json' });
  if (parsed.options.nonInteractive) configureTerminal({ interactive: false });
  if (parsed.options.folder) process.env.IPUSNAS_FOLDER = '1';
  if (parsed.options.metadata) process.env.IPUSNAS_METADATA = '1';
  if (typeof parsed.options.output === 'string') {
    process.env.IPUSNAS_OUTPUT_DIR = parsed.options.output;
  }

  if (!cli.matchedCommand && !parsed.options.help && !parsed.options.version) {
    const command = parsed.args[0];
    if (command) {
      const message = `Unknown command: ${command}`;
      const hint = 'Run `ipusnas --help` to see available commands.';
      if (isJson()) printJson({ error: { message, hint } });
      logger.error(message);
      logger.hint(hint);
      process.exitCode = 1;
    } else {
      cli.outputHelp();
    }
  }
} catch (err: unknown) {
  // cac throws synchronously for bad usage (unknown option, missing arg).
  const message = err instanceof Error ? err.message : String(err);
  if (isJson()) printJson({ error: { message, hint: null } });
  logger.error(message);
  process.exitCode = 1;
}
