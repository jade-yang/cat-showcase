const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('P3 low-risk hardening', () => {
  let tempDir;
  let catsFile;
  let usersFile;
  let commentsFile;
  let uploadDir;
  let server;
  let baseUrl;
  let token;
  let adminToken;
  let adminCookie;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p3-'));
    catsFile = path.join(tempDir, 'cats.json');
    usersFile = path.join(tempDir, 'users.json');
    commentsFile = path.join(tempDir, 'comments.json');
    uploadDir = path.join(tempDir, 'uploads');
    fs.writeFileSync(catsFile, JSON.stringify([
      { id: 'cat-a', name: 'A', breed: 'x', age: 1, traits: ['t'], uploadedByUser: false },
      { id: 'cat-b', name: 'B', breed: 'x', age: 1, traits: ['t'], uploadedByUser: false }
    ], null, 2));
    // /admin 门禁放行后需要能读取页面文件
    fs.writeFileSync(path.join(tempDir, 'admin.html'), '<!doctype html><title>admin</title>');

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
        username: 'p3user', displayName: 'P3', email: 'p3@example.com', password: 'password123'
      })
    });
    token = registered.body.data.token;

    const adminLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD })
    });
    adminToken = adminLogin.body.data.token;
    adminCookie = (adminLogin.response.headers.getSetCookie() || [])
      .find((cookie) => cookie.startsWith('admin_page='));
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
    return { response, body, text };
  }

  function authHeaders() {
    return { authorization: `Bearer ${token}` };
  }

  it('rejects comments for missing cats, accepts existing cats, leaves no lock files', async () => {
    const missing = await request('/api/cats/cat-missing/comments', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ content: 'hello' })
    });
    assert.equal(missing.response.status, 404);
    assert.equal(missing.body.message, '猫咪不存在');

    const ok = await request('/api/cats/cat-a/comments', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ content: 'hello' })
    });
    assert.equal(ok.response.status, 201);

    assert.equal(fs.existsSync(path.join(tempDir, 'comments.json.lock')), false);
  });

  it('does not echo body-parser internals on malformed JSON', async () => {
    const malformed = await request('/api/auth/login', {
      method: 'POST',
      body: '{"username":'
    });
    assert.equal(malformed.response.status, 400);
    assert.equal(malformed.body.message, '请求参数不正确');
    assert.doesNotMatch(malformed.text, /Unexpected|position|JSON/i);
  });

  it('gates the admin page behind an admin login cookie', async () => {
    const anonymous = await fetch(`${baseUrl}/admin`, { redirect: 'manual' });
    assert.equal(anonymous.status, 302);
    assert.equal(anonymous.headers.get('location'), '/');

    const legacyPath = await fetch(`${baseUrl}/admin.html`, { redirect: 'manual' });
    assert.equal(legacyPath.status, 302);
    assert.equal(legacyPath.headers.get('location'), '/admin');

    assert.ok(adminCookie, 'admin login must issue the gate cookie');
    const authed = await fetch(`${baseUrl}/admin`, { headers: { cookie: adminCookie } });
    assert.equal(authed.status, 200);
    assert.match(await authed.text(), /<title>admin<\/title>/);
  });

  it('paginates cat and user lists when limit is provided', async () => {
    const limited = await request('/api/cats?limit=1');
    assert.equal(limited.response.status, 200);
    assert.equal(limited.body.data.length, 1);

    const created = await request('/api/cats', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name: 'C', breed: 'x', age: 1, traits: ['t'] })
    });
    assert.equal(created.response.status, 201);

    const all = await request('/api/cats');
    assert.equal(all.body.data.length, 3);

    const offset = await request('/api/cats?limit=1&offset=1');
    assert.equal(offset.body.data.length, 1);
    assert.notEqual(offset.body.data[0].id, limited.body.data[0].id);

    const users = await request('/api/admin/users?limit=1', {
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(users.response.status, 200);
    assert.equal(users.body.data.length, 1);
  });

  it('clears stale locks left by a crashed process', async () => {
    const lockPath = path.join(tempDir, 'cats.json.lock');
    fs.writeFileSync(lockPath, '99999@old');
    const past = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(lockPath, past, past);

    const created = await request('/api/cats', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name: 'D', breed: 'x', age: 1, traits: ['t'] })
    });
    assert.equal(created.response.status, 201);
    assert.equal(fs.existsSync(lockPath), false);
  });
});
