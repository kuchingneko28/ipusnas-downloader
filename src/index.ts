#!/usr/bin/env bun
import { cac } from 'cac';
import packageJson from '../package.json';
import { registerCommands } from './cli/commands';
import { isJson, logger, printJson } from './ui';
import { configureTerminal, setQuiet, setVerbose } from './ui/terminal';
import { purgeStaleTmpFiles } from './utils/paths';

const cli = cac('ipusnas');
cli.usage('<command> [options]');
cli.option('-v, --verbose', 'Enable verbose logging');
cli.option('--quiet', 'Only show warnings and errors');
cli.option('--json', 'Machine-readable JSON output');
cli.option('--non-interactive', 'Disable interactive prompts');
cli.option('-o, --output <dir>', 'Directory for downloaded books (default: downloads/)');
cli.option('--folder', 'Put each book in its own folder');
cli.option('--metadata', 'Write an info.json next to each book');
registerCommands(cli);

cli.example('ipusnas search "prabowo"');
cli.example('ipusnas search "prabowo" --json');
cli.example('ipusnas download <book-id> --output ~/Books');
cli.example('ipusnas register --force');

// Render a lean help: keep the command and option tables, drop cac's per-command
// `--help` dump, and show a single hint instead. Only the root help gets it.
cli.help((sections) => {
  const kept = sections.filter((section) => !section.title?.startsWith('For more info'));
  if (kept.some((section) => section.title === 'Commands')) {
    kept.push({ body: "Run `ipusnas <command> --help` to see a command's options." });
  }
  return kept;
});
// `-V` for version so it does not shadow `-v, --verbose`.
cli.version(packageJson.version, '-V, --version');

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

// Apply flags before cli.parse(): command actions run during parse, so verbose,
// quiet, and JSON mode must already be active when a command logs its first line.
setVerbose(process.argv.includes('--verbose') || process.argv.some((arg) => /^-v+$/.test(arg)));
setQuiet(process.argv.includes('--quiet'));
if (process.argv.includes('--json')) configureTerminal({ mode: 'json' });
if (process.argv.includes('--non-interactive')) configureTerminal({ interactive: false });
if (process.argv.includes('--folder')) process.env.IPUSNAS_FOLDER = '1';
if (process.argv.includes('--metadata')) process.env.IPUSNAS_METADATA = '1';
purgeStaleTmpFiles();

// Restore the cursor if a concurrent progress display was interrupted.
process.on('SIGINT', () => {
  process.stdout.write('\x1b[?25h\n');
  process.exit(130);
});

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
