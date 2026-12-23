const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { createRateLimiter } = require('../middleware/rateLimit');

describe('WB-03: registration conflict responses do not enumerate fields', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb03-'));
    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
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

  async function register(payload) {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { response, body, text };
  }

  it('returns byte-identical conflict responses for email, username and both duplicates', async () => {
    const original = await register({
      username: 'wb03taken',
      displayName: 'Taken',
      email: 'wb03taken@example.com',
      password: 'password123'
    });
    assert.equal(original.response.status, 201);
    assert.equal(original.body.success, true);

    const duplicateEmail = await register({
      username: 'wb03newuser',
      displayName: 'New',
      email: 'wb03taken@example.com',
      password: 'password123'
    });
    const duplicateUsername = await register({
      username: 'wb03taken',
      displayName: 'New',
      email: 'wb03new@example.com',
      password: 'password123'
    });
    const duplicateBoth = await register({
      username: 'wb03taken',
      displayName: 'New',
      email: 'wb03taken@example.com',
      password: 'password123'
    });
    const duplicateEmailCase = await register({
      username: 'wb03newuser2',
      displayName: 'New',
      email: 'WB03TAKEN@EXAMPLE.COM',
      password: 'password123'
    });
    const duplicateUsernameCase = await register({
      username: 'WB03TAKEN',
      displayName: 'New',
      email: 'wb03new2@example.com',
      password: 'password123'
    });

    for (const result of [duplicateEmail, duplicateUsername, duplicateBoth, duplicateEmailCase, duplicateUsernameCase]) {
      assert.equal(result.response.status, 400);
      assert.equal(result.body.success, false);
      assert.equal(result.text, duplicateEmail.text);
    }
    assert.equal(duplicateEmail.text, duplicateUsername.text);
    assert.equal(duplicateEmail.text, duplicateBoth.text);
    assert.equal(duplicateEmail.body.message, '该账号已存在，请更换后重试');
    assert.equal(/邮箱|用户名|email|username/i.test(duplicateEmail.body.message), false);
    assert.equal(duplicateEmail.text.includes('wb03taken'), false);

    // 正常注册不受影响
    const fresh = await register({
      username: 'wb03fresh',
      displayName: 'Fresh',
      email: 'wb03fresh@example.com',
      password: 'password123'
    });
    assert.equal(fresh.response.status, 201);
    assert.equal(fresh.body.success, true);
    assert.equal(fresh.body.data.user.role, 'user');
    assert.equal(typeof fresh.body.data.token, 'string');

    // 非冲突校验错误仍保留可读提示，且与冲突文案不同
    const missing = await register({ username: '', email: '', password: '' });
    assert.equal(missing.response.status, 400);
    assert.notEqual(missing.text, duplicateEmail.text);
    const badEmail = await register({
      username: 'wb03badmail',
      displayName: 'Bad',
      email: 'not-an-email',
      password: 'password123'
    });
    assert.equal(badEmail.response.status, 400);
    assert.equal(badEmail.body.message, '邮箱格式不正确');
  });

  it('keeps registration rate limiting in place', async () => {
    const rateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb03-rate-'));
    const app = createApp({
      dataFile: path.join(rateDir, 'cats.json'),
      usersFile: path.join(rateDir, 'users.json'),
      commentsFile: path.join(rateDir, 'comments.json'),
      staticDir: rateDir,
      uploadDir: path.join(rateDir, 'uploads'),
      seedData: [],
      limiters: {
        register: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 2, message: '注册过于频繁，请稍后再试' })
      }
    });
    const rateServer = app.listen(0);
    await new Promise((resolve) => rateServer.once('listening', resolve));
    const rateUrl = `http://127.0.0.1:${rateServer.address().port}`;
    try {
      const post = (body) => fetch(`${rateUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal((await post({})).status, 400);
      assert.equal((await post({})).status, 400);
      const limited = await post({});
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    } finally {
      await new Promise((resolve, reject) => rateServer.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(rateDir, { recursive: true, force: true });
    }
  });
});
