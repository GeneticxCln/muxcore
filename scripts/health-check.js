import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

const config = loadConfig(process.env);
const quiet = process.argv.includes('--quiet');
const timeoutMs = 10000;
const dataDir = config.dataDir;
const secretPath = path.join(dataDir, 'tunnel-secret');
const tunnelUrlPath = path.join(dataDir, 'tunnel-manifest-url.txt');

const secret = fs.existsSync(secretPath) ? fs.readFileSync(secretPath, 'utf8').trim() : '';
const tunnelUrl = fs.existsSync(tunnelUrlPath)
  ? fs.readFileSync(tunnelUrlPath, 'utf8').trim()
  : '';

const targets = [
  {
    name: 'addon server',
    optional: false,
    url: `http://127.0.0.1:${config.port}/manifest.json`
  },
  {
    name: 'secret proxy',
    optional: true,
    url: secret ? `http://127.0.0.1:${process.env.TUNNEL_PROXY_PORT || '7100'}/${secret}/manifest.json` : null
  },
  {
    name: 'stable tunnel',
    optional: true,
    url: tunnelUrl || null
  }
];

async function check(target) {
  if (!target.url) {
    if (target.optional) {
      return { name: target.name, ok: true, skipped: true, detail: 'not configured (local mode)' };
    }
    return { name: target.name, ok: false, error: 'configuration missing' };
  }

  const started = Date.now();
  try {
    const response = await fetch(target.url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await response.text();
    let manifest = null;
    try {
      manifest = JSON.parse(text);
    } catch {
      // A tunnel warning page or proxy error is a failed health check.
    }

    return {
      name: target.name,
      ok: response.ok && Boolean(manifest?.id),
      statusCode: response.status,
      latencyMs: Date.now() - started,
      error: response.ok && manifest?.id ? undefined : 'manifest response invalid'
    };
  } catch (err) {
    return {
      name: target.name,
      ok: false,
      latencyMs: Date.now() - started,
      error: err.name === 'TimeoutError' ? 'timeout' : (err.code || err.message)
    };
  }
}

const checks = await Promise.all(targets.map(check));
const failed = checks.filter((c) => !c.ok);
const report = {
  checkedAt: new Date().toISOString(),
  overall: failed.length === 0 ? 'ok' : 'down',
  checks: checks.map(({ name, ok, skipped, detail, statusCode, latencyMs, error }) => ({
    name,
    ok,
    ...(skipped ? { skipped: true } : {}),
    ...(detail ? { detail } : {}),
    statusCode,
    latencyMs,
    error
  }))
};

fs.mkdirSync(dataDir, { recursive: true });
const reportPath = path.join(dataDir, 'health.json');
const tempPath = `${reportPath}.tmp-${process.pid}`;
fs.writeFileSync(tempPath, JSON.stringify(report, null, 2), { mode: 0o600 });
fs.chmodSync(tempPath, 0o600);
fs.renameSync(tempPath, reportPath);

if (!quiet || failed.length > 0) {
  for (const check of checks) {
    const statusLabel = check.skipped ? 'SKIP' : (check.ok ? 'OK' : 'FAIL');
    const detail = check.skipped
      ? `SKIPPED (${check.detail || 'not configured'})`
      : check.ok
        ? `${check.statusCode} ${check.latencyMs}ms`
        : `DOWN (${check.error})`;
    console.log(`[health] ${statusLabel} ${check.name}: ${detail}`);
  }
  console.log(`[health] overall: ${report.overall}`);
}

if (failed.length > 0) process.exitCode = 1;
