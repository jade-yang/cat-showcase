const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

function rawRequest(baseUrl, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET',
      headers
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, rawHeaders: res.rawHeaders }));
    });
    req.on('error', reject);
    req.end();
  });
}

function hstsValues(rawHeaders) {
  const values = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === 'strict-transport-security') {
      values.push(rawHeaders[i + 1]);
    }
  }
  return values;
}

describe('F1 / VULN-20261222-02: single HSTS header', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-f1-'));
    const catsFile = path.join(tempDir, 'cats.json');
    const usersFile = path.join(tempDir, 'users.json');
    fs.writeFileSync(catsFile, '[]');

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: [],
      trustProxy: 1
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('emits exactly one HSTS header with the unified one-year policy over HTTPS', async () => {
    const res = await rawRequest(baseUrl, '/api/health', { 'x-forwarded-proto': 'https' });
    assert.equal(res.status, 200);
    assert.deepEqual(hstsValues(res.rawHeaders), ['max-age=31536000; includeSubDomains']);
  });

  it('does not emit HSTS on plain HTTP (including legacy ENABLE_HSTS env)', async () => {
    const previous = process.env.ENABLE_HSTS;
    process.env.ENABLE_HSTS = '1';
    try {
      const res = await rawRequest(baseUrl, '/api/health');
      assert.equal(res.status, 200);
      assert.deepEqual(hstsValues(res.rawHeaders), []);
    } finally {
      if (previous === undefined) delete process.env.ENABLE_HSTS;
      else process.env.ENABLE_HSTS = previous;
    }
  });
});
