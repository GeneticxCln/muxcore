#!/usr/bin/env node
/**
 * Scan any document (.m3u, .m3u8, .txt, .md, .csv, .docx) containing raw IPTV
 * links through the full 4-stage verification pipeline and generate a brand-new
 * clean document containing ONLY verified working streams.
 *
 * Usage:
 *   npm run scan:doc -- doc/my-links.txt
 *   npm run scan:doc -- path/to/dump.docx --out doc/working/clean.m3u --one-per-channel
 *   npm run scan:doc -- doc/raw.m3u --format txt
 */
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { scanDocToWorkingFile } from '../src/docCleaner.js';
import { closePinnedAgent } from '../src/security/ssrf.js';

function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    format: 'm3u',
    onePerChannel: false,
    help: false,
    error: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--one-per-channel') {
      opts.onePerChannel = true;
    } else if (arg === '--format') {
      if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
        opts.error = 'Missing value for --format (expected m3u or txt)';
        return opts;
      }
      opts.format = argv[++i].toLowerCase();
    } else if (arg.startsWith('--format=')) {
      opts.format = arg.slice('--format='.length).toLowerCase();
    } else if (arg === '--out' || arg === '-o') {
      if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
        opts.error = `Missing value for ${arg}`;
        return opts;
      }
      opts.out = argv[++i];
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
    } else if (arg.startsWith('-')) {
      opts.error = `Unknown option: ${arg}`;
      return opts;
    } else if (!opts.input) {
      opts.input = arg;
    } else {
      opts.error = `Unexpected extra argument: ${arg}`;
      return opts;
    }
  }
  if (!opts.help && opts.format !== 'm3u' && opts.format !== 'txt') {
    opts.error = `Unsupported --format "${opts.format}" (expected "m3u" or "txt")`;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`[scan:doc] Error: ${opts.error}`);
    console.error('Run with --help for usage.');
    process.exit(2);
  }
  if (opts.help || !opts.input) {
    console.log(
      'Usage: npm run scan:doc -- <input-file> [--out <output-file>] [--format m3u|txt] [--one-per-channel]\n\n' +
      'Scans all links in <input-file> (.m3u, .m3u8, .txt, .md, .csv, .docx), runs 4-stage\n' +
      'verification (HTTP -> playlist expansion -> media sniff -> ffprobe/ffmpeg decode),\n' +
      'and writes a new clean document containing ONLY verified working streams.\n' +
      'Default output: doc/working/<name>-working.<m3u|txt>'
    );
    process.exit(opts.help ? 0 : 1);
  }

  const config = loadConfig(process.env);
  const inputPath = path.resolve(process.cwd(), opts.input);
  const outputPath = opts.out ? path.resolve(process.cwd(), opts.out) : null;

  console.log(`[scan:doc] Scanning ${inputPath} (format=${opts.format}, onePerChannel=${opts.onePerChannel})...`);
  let lastLine = '';
  try {
    const result = await scanDocToWorkingFile({
      inputPath,
      config,
      outputPath,
      format: opts.format,
      onePerChannel: opts.onePerChannel,
      onProgress: (p) => {
        if (!p?.running) return;
        const line = `[scan:doc] phase=${p.phase} http=${p.httpCompleted}/${p.totalQueued} stage4=${p.playbackCompleted}/${p.playbackQueued} playable=${p.playableFound}`;
        if (line !== lastLine) {
          lastLine = line;
          console.log(line);
        }
      }
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.written) {
      process.exitCode = 2;
    }
  } finally {
    await closePinnedAgent().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`[scan:doc] Error: ${err.message}`);
  process.exit(1);
});
