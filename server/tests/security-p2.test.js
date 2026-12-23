const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('P2 security hardening', () => {
  let tempDir;
  let catsFile;
  let usersFile;
  let commentsFile;
  let uploadDir;
  let server;
  let baseUrl;
  let token;
  let validPng;

  before(async () => {
    validPng = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 }
      }
    }).png().toBuffer();

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p2-'));
    catsFile = path.join(tempDir, 'cats.json');
    usersFile = path.join(tempDir, 'users.json');
    commentsFile = path.join(tempDir, 'comments.json');
    uploadDir = path.join(tempDir, 'uploads');
    fs.writeFileSync(catsFile, JSON.stringify([
      { id: 'cat-p2', name: '测试猫', breed: '橘猫', age: 1, traits: ['贪吃'], uploadedByUser: false, likes: 0 }
    ], null, 2));

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      commentsFile,
      staticDir: tempDir,
      uploadDir,
      seedData: []
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const registered = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'p2user', displayName: 'P2', email: 'p2@example.com', password: 'password123'
      })
    });
    token = registered.body.data.token;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function request(pathname, options = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        ...(options.headers || {})
      }
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { response, body };
  }

  it('sets security headers, hides X-Powered-By and restricts CORS', async () => {
    const { response } = await request('/api/health', {
      headers: { origin: 'https://evil.example' }
    });
    assert.equal(response.status, 200);

    const csp = response.headers.get('content-security-policy');
    assert.ok(csp, 'missing CSP');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'script-src must not allow unsafe-inline');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('strict-transport-security'), null);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });

  it('exposes a health endpoint', async () => {
    const { response, body } = await request('/api/health');
    assert.equal(response.status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.success, true);
  });

  it('re-encodes real images and rejects disguised content', async () => {
    const authHeaders = { authorization: `Bearer ${token}` };

    const valid = new FormData();
    valid.append('image', new Blob([validPng], { type: 'image/png' }), 'cat.png');
    const uploaded = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: valid
    });
    assert.equal(uploaded.status, 201);
    const uploadedBody = await uploaded.json();
    assert.match(uploadedBody.data.path, /^\/uploads\/\d+-[a-f0-9]{12}\.webp$/);

    const served = await fetch(`${baseUrl}${uploadedBody.data.path}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    assert.match(served.headers.get('content-type') || '', /image\/webp/);

    const storedPath = path.join(uploadDir, path.basename(uploadedBody.data.path));
    const stored = fs.readFileSync(storedPath);
    assert.equal((await sharp(stored).metadata()).format, 'webp');
    assert.equal(stored.includes(Buffer.from('<script>')), false);

    const polyglot = new FormData();
    polyglot.append('image', new Blob([
      Buffer.concat([validPng, Buffer.from('<script>alert(1)</script>')])
    ], { type: 'image/png' }), 'polyglot.png');
    const sanitized = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST', headers: authHeaders, body: polyglot
    });
    assert.equal(sanitized.status, 201);
    const sanitizedBody = await sanitized.json();
    const sanitizedStored = fs.readFileSync(path.join(uploadDir, path.basename(sanitizedBody.data.path)));
    assert.equal((await sharp(sanitizedStored).metadata()).format, 'webp');
    assert.equal(sanitizedStored.includes(Buffer.from('<script>')), false);

    const disguised = new FormData();
    disguised.append('image', new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/png' }), 'evil.png');
    const rejected = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST', headers: authHeaders, body: disguised
    });
    assert.equal(rejected.status, 400);

    const truncated = new FormData();
    truncated.append('image', new Blob([validPng.subarray(0, 20)], { type: 'image/png' }), 'truncated.png');
    const rejectedTruncated = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST', headers: authHeaders, body: truncated
    });
    assert.equal(rejectedTruncated.status, 400);

    const svg = new FormData();
    svg.append('image', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' }), 'x.svg');
    const rejectedSvg = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST', headers: authHeaders, body: svg
    });
    assert.equal(rejectedSvg.status, 400);

    assert.equal(fs.readdirSync(uploadDir).length, 2);
  });

  it('enforces field length limits on register, login and comments', async () => {
    const longName = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'u'.repeat(40), email: 'long@example.com', password: 'password123'
      })
    });
    assert.equal(longName.response.status, 400);

    const longDisplay = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'displayuser', displayName: 'd'.repeat(50), email: 'display@example.com', password: 'password123'
      })
    });
    assert.equal(longDisplay.response.status, 400);

    const longPassword = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'passuser', email: 'pass@example.com', password: 'p'.repeat(200)
      })
    });
    assert.equal(longPassword.response.status, 400);

    const badComment = await request('/api/cats/cat-p2/comments', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ content: 12345 })
    });
    assert.equal(badComment.response.status, 400);
  });

  it('rejects oversized inline data images and oversized JSON bodies', async () => {
    const authHeaders = { authorization: `Bearer ${token}` };
    const created = await request('/api/cats', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: '数据图猫', breed: '橘猫', age: 1, traits: ['贪吃'] })
    });
    const ownCatId = created.body.data.id;
    const hugeDataUrl = 'data:image/png;base64,' + 'A'.repeat(1_600_000);

    const rejected = await request(`/api/cats/${ownCatId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        name: '大图猫', breed: '橘猫', age: 1, traits: ['贪吃'], img: hugeDataUrl
      })
    });
    assert.equal(rejected.response.status, 400);

    const tooLarge = await request(`/api/cats/${ownCatId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ name: 'x'.repeat(2_200_000) })
    });
    assert.equal(tooLarge.response.status, 413);
  });

  it('keeps counters consistent under concurrent increments and leaves no temp files', async () => {
    const authHeaders = { authorization: `Bearer ${token}` };
    const results = await Promise.all(Array.from({ length: 10 }, () => request('/api/cats/cat-p2/stats', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ likes: 1 })
    })));
    assert.ok(results.every(({ response }) => response.status === 200));

    // 新语义：同一用户对同一只猫只计 1 次，并发 10 次请求也只能增加 1
    const detail = await request('/api/cats/cat-p2');
    assert.equal(detail.body.data.likes, 1);

    const leftovers = fs.readdirSync(tempDir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });
});
