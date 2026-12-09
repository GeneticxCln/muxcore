import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

function parsePort(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const config = loadConfig(process.env);
const secretPath = path.join(config.dataDir, 'tunnel-secret');
const secret = fs.existsSync(secretPath) ? fs.readFileSync(secretPath, 'utf8').trim() : '';
const listenPort = parsePort(process.env.TUNNEL_PROXY_PORT, 7100);
const targetPort = parsePort(process.env.PORT, config.port);

if (!secret) {
  console.error(`[proxy] Missing ${secretPath}; refusing to expose the addon without a secret path.`);
  process.exit(1);
}

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const prefix = `/${secret}`;
const allowed = (p) =>
  p === '/manifest.json' ||
  p.startsWith('/catalog/') ||
  p.startsWith('/meta/') ||
  p.startsWith('/stream/') ||
  p.startsWith('/play/');

const server = http.createServer((req, res) => {
  if (!ALLOWED_METHODS.has(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' }).end('method not allowed');
    return;
  }

  let parsed;
  try {
    parsed = new URL(req.url, 'http://127.0.0.1');
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }

  const candidatePrefix = parsed.pathname.slice(0, prefix.length);
  if (!safeEqual(candidatePrefix, prefix)) {
    res.writeHead(404).end('not found');
    return;
  }

  const stripped = parsed.pathname.slice(prefix.length) || '/';
  if (!allowed(stripped)) {
    res.writeHead(404).end('not found');
    return;
  }

  const started = Date.now();
  // Never trust client-supplied x-forwarded-host/x-forwarded-proto (spoofable by tunnel callers);
  // derive forwarded host strictly from a validated Host header and infer https for non-loopback hosts.
  const rawHost = String(req.headers.host || '').trim();
  const safeHost = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:]+\])(:\d{1,5})?$/i.test(rawHost)
    ? rawHost
    : '';
  const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(safeHost);
  const forwardedProto = isLocalHost ? 'http' : 'https';
  const relayHeaders = safeHost
    ? {
        'x-forwarded-proto': forwardedProto,
        'x-forwarded-host': safeHost,
        'x-forwarded-prefix': prefix
      }
    : {};
  // Strip spoofing-prone and privileged headers before proxying to loopback backend
  const sanitizedHeaders = { ...req.headers };
  for (const h of [
    'x-relay-base',
    'x-admin-token',
    'authorization',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-prefix'
  ]) {
    delete sanitizedHeaders[h];
  }
  const upstream = http.request({
    host: '127.0.0.1',
    port: targetPort,
    path: stripped + parsed.search,
    method: req.method,
    headers: { ...sanitizedHeaders, ...relayHeaders, host: `127.0.0.1:${targetPort}` }
  }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.on('aborted', () => {
      if (!res.writableEnded) res.destroy();
    });
    up.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    up.on('close', () => {
      if (!up.complete && !res.writableEnded) res.destroy();
    });
    up.pipe(res);
    console.log(`${req.method} ${stripped} ${up.statusCode} ${Date.now() - started}ms`);
  });

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
    } else {
      res.destroy();
    }
    console.log(`${req.method} ${stripped} 502 ${err.message}`);
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      upstream.destroy();
    }
  });

  // Series metadata can call get_series_info (60s); relayed streams (/play/) stay open indefinitely.
  if (!stripped.startsWith('/play/')) {
    upstream.setTimeout(60000, () => upstream.destroy(new Error('timeout')));
  }
  req.pipe(upstream);
});

server.on('error', (err) => {
  console.error(`[proxy] Listen failed: ${err.message}`);
  process.exit(1);
});

server.listen(listenPort, '127.0.0.1', () => {
  console.log(`[proxy] Secret proxy listening on 127.0.0.1:${listenPort} -> 127.0.0.1:${targetPort}`);
});

function shutdown(signal) {
  console.log(`[proxy] ${signal}: stopping`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
