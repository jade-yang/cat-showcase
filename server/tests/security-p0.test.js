const assert = require('node:assert/strict');
const { after, before, beforeEach, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 必须在加载 server（dotenv）之前设置，避免测试依赖真实 .env 的管理员口令
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { UserService } = require('../services/userService');

describe('P0 security regressions', () => {
  let tempDir;
  let catsFile;
  let usersFile;
  let server;
  let baseUrl;
  let seedCats;
  let user1;
  let user2;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p0-'));
    catsFile = path.join(tempDir, 'cats.json');
    usersFile = path.join(tempDir, 'users.json');

    // 在临时静态根中放入“本不应被公开”的文件，验证白名单与阻断规则
    fs.mkdirSync(path.join(tempDir, 'server', 'data'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'server', 'data', 'tokens.json'), '[]');
    fs.writeFileSync(path.join(tempDir, 'server.js'), 'console.log("secret")');
    fs.mkdirSync(path.join(tempDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.git', 'config'), '[core]');
    fs.mkdirSync(path.join(tempDir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.claude', 'settings.local.json'), '{}');
    fs.writeFileSync(path.join(tempDir, 'package.json'), '{"secret":true}');
    fs.writeFileSync(path.join(tempDir, 'index.html'), '<h1>home</h1>');
    fs.writeFileSync(path.join(tempDir, 'script.js'), 'window.APP = true;');
    fs.writeFileSync(path.join(tempDir, 'play.js'), 'window.CAT_PLAY = true;');

    const svc = new UserService({ dataFile: usersFile });
    user1 = svc.register({ username: 'userone', displayName: 'User One', email: 'one@example.com', password: 'password123' });
    user2 = svc.register({ username: 'usertwo', displayName: 'User Two', email: 'two@example.com', password: 'password123' });

    seedCats = [
      { id: 'cat-system', name: '系统猫', breed: '布偶猫', age: 2, traits: ['安静'], uploadedByUser: false },
      { id: 'cat-user1', name: '用户猫', breed: '橘猫', age: 1, traits: ['贪吃'], uploadedByUser: true, uploaderId: user1.user.id },
      { id: 'cat-legacy', name: '历史猫', breed: '三花猫', age: 3, traits: ['粘人'], uploadedByUser: true },
      { id: 'cat-user2', name: '他人猫', breed: '蓝猫', age: 1, traits: ['胆小'], uploadedByUser: true, uploaderId: user2.user.id }
    ];

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: seedCats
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

  beforeEach(() => {
    fs.writeFileSync(catsFile, JSON.stringify(seedCats, null, 2));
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
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON 响应 */ }
    return { response, body, text };
  }

  it('blocks sensitive static paths and serves only the frontend whitelist', async () => {
    for (const pathname of [
      '/server/data/tokens.json',
      '/server.js',
      '/.git/config',
      '/.claude/settings.local.json',
      '/package.json'
    ]) {
      const { response } = await request(pathname);
      assert.equal(response.status, 404, pathname);
    }

    const home = await request('/');
    assert.equal(home.response.status, 200);
    assert.match(home.text, /home/);

    const script = await request('/script.js');
    assert.equal(script.response.status, 200);
    assert.match(script.text, /APP/);

    const play = await request('/play.js');
    assert.equal(play.response.status, 200);
    assert.match(play.text, /CAT_PLAY/);
  });

  it('denies non-owner edits and deletes, including system and legacy cats', async () => {
    const asUser1 = (method, catId, body) => request(`/api/cats/${catId}`, {
      method,
      headers: { authorization: `Bearer ${user1.token}` },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const validBody = { name: '改名', breed: '橘猫', age: 2, traits: ['贪吃'] };

    let result = await asUser1('PUT', 'cat-system', validBody);
    assert.equal(result.response.status, 403);

    result = await asUser1('DELETE', 'cat-system');
    assert.equal(result.response.status, 403);

    result = await asUser1('PUT', 'cat-legacy', validBody);
    assert.equal(result.response.status, 403);

    result = await asUser1('PUT', 'cat-user2', validBody);
    assert.equal(result.response.status, 403);

    result = await asUser1('PUT', 'cat-user1', validBody);
    assert.equal(result.response.status, 200);
    assert.equal(result.body.data.name, '改名');
  });

  it('clamps traits and rejects attribute-breaking image URLs', async () => {
    const manyTraits = Array.from({ length: 30 }, (_, index) => `${'长'.repeat(60)}-${index}`);
    const clamped = await request('/api/cats/cat-user1', {
      method: 'PUT',
      headers: { authorization: `Bearer ${user1.token}` },
      body: JSON.stringify({ name: '名', breed: '种', age: 1, traits: manyTraits })
    });

    assert.equal(clamped.response.status, 200);
    assert.ok(clamped.body.data.traits.length <= 12);
    assert.ok(clamped.body.data.traits.every((trait) => trait.length <= 40));

    const badImage = await request('/api/cats/cat-user1', {
      method: 'PUT',
      headers: { authorization: `Bearer ${user1.token}` },
      body: JSON.stringify({
        name: '名',
        breed: '种',
        age: 1,
        traits: ['正常'],
        img: 'https://evil.example/x" onerror=alert(1)'
      })
    });
    assert.equal(badImage.response.status, 400);
  });

  it('preserves system-cat metadata and ignores client spoofing', async () => {
    const adminLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD })
    });
    assert.equal(adminLogin.response.status, 200);
    assert.equal(adminLogin.body.data.user.mustChangePassword, true);
    let adminToken = adminLogin.body.data.token;
    const changedAdminPassword = 'test-admin-password-2';
    const passwordChange = await request('/api/admin/change-password', {
      method: 'PUT',
      headers: { authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        oldPassword: process.env.ADMIN_PASSWORD,
        newPassword: changedAdminPassword,
        confirmPassword: changedAdminPassword
      })
    });
    assert.equal(passwordChange.response.status, 200);
    const adminRelogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: changedAdminPassword })
    });
    assert.equal(adminRelogin.response.status, 200);
    adminToken = adminRelogin.body.data.token;

    const systemCat = await request('/api/admin/cats', {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: '新系统猫',
        breed: '布偶猫',
        age: 2,
        traits: ['安静'],
        isSystemCat: true,
        uploaderId: 'forged-uploader',
        uploaderName: '伪造上传者'
      })
    });
    assert.equal(systemCat.response.status, 201);
    assert.equal(systemCat.body.data.uploadedByUser, false);
    assert.equal(systemCat.body.data.uploaderId, undefined);
    assert.equal(systemCat.body.data.uploaderName, undefined);

    const userCat = await request('/api/cats', {
      method: 'POST',
      headers: { authorization: `Bearer ${user1.token}` },
      body: JSON.stringify({
        name: '普通用户猫',
        breed: '橘猫',
        age: 1,
        traits: ['贪吃'],
        uploadedByUser: false,
        uploaderId: 'forged-uploader',
        uploaderName: '伪造上传者'
      })
    });
    assert.equal(userCat.response.status, 201);
    assert.equal(userCat.body.data.uploadedByUser, true);
    assert.equal(userCat.body.data.uploaderId, undefined);
    assert.equal(userCat.body.data.isOwner, true);
    assert.equal(userCat.body.data.uploaderName, 'User One');

    const forbiddenEdit = await request(`/api/cats/${systemCat.body.data.id}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${user1.token}` },
      body: JSON.stringify({ name: '越权改名', breed: '橘猫', age: 1, traits: ['贪吃'] })
    });
    assert.equal(forbiddenEdit.response.status, 403);
  });

  it('refuses to create an admin when ADMIN_PASSWORD is missing', () => {
    const previous = process.env.ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    try {
      const isolated = new UserService({ dataFile: path.join(tempDir, 'isolated-users.json') });
      assert.throws(() => isolated.ensureAdminUser(), /ADMIN_PASSWORD/);
    } finally {
      process.env.ADMIN_PASSWORD = previous;
    }
  });
});
