const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 必须在加载 server（dotenv）之前设置，避免依赖真实 .env 的管理员口令
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { UserService } = require('../services/userService');

describe('P1 security regressions', () => {
  let tempDir;
  let catsFile;
  let usersFile;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p1-'));
    catsFile = path.join(tempDir, 'cats.json');
    usersFile = path.join(tempDir, 'users.json');
    fs.writeFileSync(catsFile, JSON.stringify([
      { id: 'cat-one', name: '一号猫', breed: '橘猫', age: 1, traits: ['贪吃'], uploadedByUser: false }
    ], null, 2));

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: []
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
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

  async function register(username) {
    const { body } = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username,
        displayName: username,
        email: `${username}@example.com`,
        password: 'password123'
      })
    });
    return body.data;
  }

  async function loginAsAdmin() {
    const { body } = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD })
    });
    return body.data && body.data.token;
  }

  function readTokens() {
    return JSON.parse(fs.readFileSync(path.join(tempDir, 'tokens.json'), 'utf8'));
  }

  it('stores only hashed tokens with an expiry, never plaintext', async () => {
    const account = await register('tokenuser');
    assert.ok(account.token);

    const tokens = readTokens();
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].token, undefined);
    assert.match(tokens[0].tokenHash, /^[a-f0-9]{64}$/);
    assert.ok(Date.parse(tokens[0].expiresAt) > Date.now());
    assert.ok(!JSON.stringify(tokens).includes(account.token));
  });

  it('rejects expired tokens and prunes them from disk', async () => {
    const shortDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p1-ttl-'));
    const app = createApp({
      dataFile: path.join(shortDir, 'cats.json'),
      usersFile: path.join(shortDir, 'users.json'),
      staticDir: tempDir,
      uploadDir: path.join(shortDir, 'uploads'),
      seedData: [],
      tokenTtlMs: 40
    });
    const ttlServer = app.listen(0);
    await new Promise((resolve) => ttlServer.once('listening', resolve));
    const ttlBase = `http://127.0.0.1:${ttlServer.address().port}`;

    try {
      const payload = JSON.stringify({
        username: 'ttluser', displayName: 'ttl', email: 'ttl@example.com', password: 'password123'
      });
      const registerRes = await fetch(`${ttlBase}/api/auth/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: payload
      });
      const { data } = await registerRes.json();

      await new Promise((resolve) => setTimeout(resolve, 80));

      const me = await fetch(`${ttlBase}/api/auth/me`, {
        headers: { authorization: `Bearer ${data.token}` }
      });
      assert.equal(me.status, 401);

      // 读路径不再写文件；过期记录在下次登录写入时被清理
      const relogin = await fetch(`${ttlBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ttl@example.com', password: 'password123' })
      });
      assert.equal(relogin.status, 200);

      const stored = JSON.parse(fs.readFileSync(path.join(shortDir, 'tokens.json'), 'utf8'));
      assert.equal(stored.length, 1);
      assert.ok(Date.parse(stored[0].expiresAt) > Date.now());
    } finally {
      await new Promise((resolve) => ttlServer.close(resolve));
      fs.rmSync(shortDir, { recursive: true, force: true });
    }
  });

  it('revokes every token on logout and on admin password reset', async () => {
    const account = await register('revokeuser');

    const logout = await request('/api/auth/logout', {
      method: 'POST',
      headers: { authorization: `Bearer ${account.token}` }
    });
    assert.equal(logout.response.status, 200);

    let me = await request('/api/auth/me', { headers: { authorization: `Bearer ${account.token}` } });
    assert.equal(me.response.status, 401);

    // 重新登录后由管理员重置密码，旧令牌必须立即失效
    const relogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'revokeuser@example.com', password: 'password123' })
    });
    const freshToken = relogin.body.data.token;

    const adminToken = await loginAsAdmin();
    assert.ok(adminToken);

    const reset = await request(`/api/admin/users/${account.user.id}/reset-password`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ newPassword: 'newpassword123', confirmPassword: 'newpassword123' })
    });
    assert.equal(reset.response.status, 200);

    me = await request('/api/auth/me', { headers: { authorization: `Bearer ${freshToken}` } });
    assert.equal(me.response.status, 401);
  });

  it('requires login for stats/share and rejects oversized or negative deltas', async () => {
    const anonymous = await request('/api/cats/cat-one/stats', {
      method: 'PATCH',
      body: JSON.stringify({ likes: 1 })
    });
    assert.equal(anonymous.response.status, 401);

    const anonymousShare = await request('/api/cats/cat-one/share', { method: 'PATCH' });
    assert.equal(anonymousShare.response.status, 401);

    const account = await register('statsuser');
    const authHeaders = { authorization: `Bearer ${account.token}` };

    const tooBig = await request('/api/cats/cat-one/stats', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ likes: 999 })
    });
    assert.equal(tooBig.response.status, 400);

    const negative = await request('/api/cats/cat-one/stats', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ likes: -5 })
    });
    assert.equal(negative.response.status, 400);

    const favoriteOff = await request('/api/cats/cat-one/stats', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ favorites: -1 })
    });
    assert.equal(favoriteOff.response.status, 200);

    const ok = await request('/api/cats/cat-one/stats', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ likes: 1 })
    });
    assert.equal(ok.response.status, 200);
    assert.equal(ok.body.data.likes, 1);
  });

  it('throttles repeated login failures', async () => {
    await register('bruteforce');
    let last;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = await request('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'bruteforce@example.com', password: 'wrong-password' })
      });
    }
    assert.equal(last.response.status, 429);
    assert.ok(last.response.headers.get('retry-after'));
  });

  it('migrates legacy plaintext tokens to hashes', () => {
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p1-legacy-'));
    const legacyUsers = path.join(legacyDir, 'users.json');
    const legacyTokens = path.join(legacyDir, 'tokens.json');
    const rawToken = 'legacy-plaintext-token';

    fs.writeFileSync(legacyUsers, JSON.stringify([
      { id: 'user-legacy', username: 'legacy', displayName: 'legacy', email: 'legacy@example.com', passwordHash: 'x:y', role: 'user' }
    ], null, 2));
    fs.writeFileSync(legacyTokens, JSON.stringify([
      { token: rawToken, userId: 'user-legacy', createdAt: new Date().toISOString() }
    ], null, 2));

    try {
      const service = new UserService({ dataFile: legacyUsers });
      const stored = JSON.parse(fs.readFileSync(legacyTokens, 'utf8'));
      assert.equal(stored.length, 1);
      assert.equal(stored[0].token, undefined);
      assert.match(stored[0].tokenHash, /^[a-f0-9]{64}$/);
      assert.ok(stored[0].expiresAt);
      assert.equal(service.getUserByToken(rawToken).id, 'user-legacy');
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });
});
