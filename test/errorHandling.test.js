import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';
import { createApp } from '../src/server/index.js';

describe('HTTP error handling', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-err-'));
    const dataDir = path.join(tmpDir, 'data');
    const docDir = path.join(tmpDir, 'doc');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(docDir, { recursive: true });
    const config = loadConfig({
      DB_PATH: ':memory:',
      DATA_DIR: dataDir,
      DOC_DIR: docDir,
      ADMIN_TOKEN: 'err-test-token'
    });
    db = openDatabase(':memory:');
    const repo = new AddonRepository(db, config);
    server = http.createServer(createApp({ repo, config }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    db?.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns a sanitized 400 for malformed JSON instead of a stack trace', async () => {
    const res = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":'
    });
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.match(text, /Invalid request/);
    assert.doesNotMatch(text, /SyntaxError|node_modules|\/home\//);
  });
});
