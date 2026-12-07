import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const secretPath = path.join(ROOT, 'data', 'tunnel-secret');
const secret = fs.existsSync(secretPath) ? fs.readFileSync(secretPath, 'utf8').trim() : '';
const listenPort = Number.parseInt(process.env.TUNNEL_PROXY_PORT || '7100', 10);
const targetPort = Number.parseInt(process.env.PORT || '7000', 10);

if (!secret) {
  console.error(`[proxy] Missing ${secretPath}; refusing to expose the addon without a secret path.`);
  process.exit(1);
}

const prefix = `/${secret}`;
const allowed = (p) =>
  p === '/manifest.json' ||
  p.startsWith('/catalog/') ||
  p.startsWith('/meta/') ||
  p.startsWith('/stream/');

const server = http.createServer((req, res) => {
  let parsed;
  try {
    parsed = new URL(req.url, 'http://127.0.0.1');
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }

  if (!parsed.pathname.startsWith(prefix)) {
    res.writeHead(404).end('not found');
    return;
  }

  const stripped = parsed.pathname.slice(prefix.length) || '/';
  if (!allowed(stripped)) {
    res.writeHead(404).end('not found');
    return;
  }

  const started = Date.now();
  const upstream = http.request({
    host: '127.0.0.1',
    port: targetPort,
    path: stripped + parsed.search,
    method: req.method,
    headers: { ...req.headers, host: `127.0.0.1:${targetPort}` }
  }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
    console.log(`${req.method} ${stripped} ${up.statusCode} ${Date.now() - started}ms`);
  });

  upstream.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('bad gateway');
    console.log(`${req.method} ${stripped} 502 ${err.message}`);
  });

  // Series metadata can call get_series_info and take longer than a normal page.
  upstream.setTimeout(60000, () => upstream.destroy(new Error('timeout')));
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
