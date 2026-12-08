import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

function parsePort(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

const config = loadConfig(process.env);
const keyPath = path.join(config.dataDir, 'tunnel-key');
const knownHostsPath = path.join(config.dataDir, 'srvus_known_hosts');
const secretPath = path.join(config.dataDir, 'tunnel-secret');
const urlPath = path.join(config.dataDir, 'tunnel-manifest-url.txt');
const proxyPort = parsePort(process.env.TUNNEL_PROXY_PORT, 7100);
const retryDelayMs = 5000;

if (!fs.existsSync(keyPath)) {
  console.error('[tunnel] Missing data/tunnel-key. Generate one with:');
  console.error('  ssh-keygen -t ed25519 -N "" -f data/tunnel-key');
  process.exit(1);
}
if (!fs.existsSync(secretPath)) {
  console.error('[tunnel] Missing data/tunnel-secret; refusing to expose the addon without the secret path.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(knownHostsPath), { recursive: true });
const secret = fs.readFileSync(secretPath, 'utf8').trim();
if (!secret) {
  console.error('[tunnel] data/tunnel-secret is empty.');
  process.exit(1);
}

const sshArgs = [
  '-i', keyPath,
  '-o', 'IdentitiesOnly=yes',
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=accept-new',
  '-o', `UserKnownHostsFile="${knownHostsPath.replaceAll('"', '\\"')}"`,
  '-o', 'ServerAliveInterval=30',
  '-o', 'ServerAliveCountMax=3',
  '-o', 'ExitOnForwardFailure=yes',
  '-o', 'RequestTTY=no',
  '-R', `1:localhost:${proxyPort}`,
  'srv.us'
];

let child = null;
let retryTimer = null;
let stopping = false;
let buffer = '';
let lastHost = null;

function saveManifestUrl(host) {
  if (lastHost === host) return;
  const manifestUrl = `https://${host}/${secret}/manifest.json`;
  const tempPath = `${urlPath}.tmp`;
  fs.mkdirSync(path.dirname(urlPath), { recursive: true });
  fs.writeFileSync(tempPath, manifestUrl, { mode: 0o600 });
  fs.renameSync(tempPath, urlPath);
  fs.chmodSync(urlPath, 0o600);
  lastHost = host;
  console.log(`[tunnel] Stable host: ${host}`);
}

function handleOutput(chunk) {
  const text = chunk.toString();
  buffer = `${buffer}${text}`.slice(-8192);
  const matches = [...buffer.matchAll(/https:\/\/([a-z0-9.-]+\.srv\.us)\/?/gi)];
  if (matches.length > 0) {
    saveManifestUrl(matches[matches.length - 1][1]);
  }
  if (/Permission denied|Connection refused|Could not resolve|timed out/i.test(text)) {
    console.warn(`[tunnel] ssh: ${text.trim().split(/\r?\n/).slice(-2).join(' ')}`);
  }
}

function scheduleRestart() {
  if (stopping || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    start();
  }, retryDelayMs);
}

function start() {
  if (stopping) return;
  buffer = '';
  child = spawn('ssh', sshArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', handleOutput);
  child.stderr.on('data', handleOutput);
  child.on('error', (err) => {
    console.warn(`[tunnel] Could not start ssh: ${err.message}`);
    child = null;
    if (!stopping) scheduleRestart();
  });
  child.on('close', (code) => {
    child = null;
    if (stopping) return;
    console.warn(`[tunnel] ssh exited (${code ?? 'signal'}); reconnecting in ${retryDelayMs / 1000}s`);
    scheduleRestart();
  });
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearTimeout(retryTimer);
  const activeChild = child;
  if (activeChild) {
    try {
      activeChild.kill('SIGTERM');
    } catch {
      // Ignore already exited child
    }
  }
  console.log(`[tunnel] ${signal}: stopped`);
  setTimeout(() => {
    if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
      try {
        activeChild.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }
    process.exit(0);
  }, 250).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

console.log('[tunnel] Connecting to srv.us (stable SSH-key hostname)');
start();
