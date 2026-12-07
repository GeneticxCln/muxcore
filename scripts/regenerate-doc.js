#!/usr/bin/env node
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { regenerateDoc } from '../src/docRegenerator.js';

const HELP = `Usage: npm run regen:doc -- [options]

Rebuild doc/tv.txt from the latest committed scan's active, playable streams.

Options:
  --dry-run            Print what would be written without changing any file
  --one-per-channel    Keep only the best URL for each channel
  --output <path>      Write to a different file (default: <DOC_DIR>/tv.txt)
  -h, --help           Show this help

The previous file is backed up under data/backups/ before it is replaced.
The script never prints stream URLs or credentials.`;

function parseArgs(argv) {
  const options = { dryRun: false, onePerChannel: false, output: null, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--one-per-channel') {
      options.onePerChannel = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--output') {
      options.output = argv[i + 1];
      if (!options.output) throw new Error('--output requires a path');
      i += 1;
    } else if (arg.startsWith('--output=')) {
      options.output = arg.slice('--output='.length);
      if (!options.output) throw new Error('--output requires a path');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const config = loadConfig(process.env);
  const db = openDatabase(config.dbPath);

  try {
    const summary = regenerateDoc({
      db,
      config,
      outputPath: options.output ? path.resolve(process.cwd(), options.output) : null,
      onePerChannel: options.onePerChannel,
      dryRun: options.dryRun
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(`[regen-doc] ${error.message}`);
  process.exitCode = 1;
});
