const assert = require('node:assert/strict');
const { after, before, beforeEach, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { UserService } = require('../services/userService');

describe('F2 / VULN-20261222-03: no uploaderId in cat API responses', () => {
  let tempDir;
  let catsFile;
  let usersFile;
  let server;
  let baseUrl;
  let seedCats;
  let user1;
  let user2;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-f2-'));
    catsFile = path.join(tempDir, 'cats.json');
    usersFile = path.join(tempDir, 'users.json');

    const svc = new UserService({ dataFile: usersFile });
    user1 = svc.register({ username: 'f2userone', displayName: 'F2 User One', email: 'f2one@example.com', password: 'password123' });
    user2 = svc.register({ username: 'f2usertwo', displayName: 'F2 User Two', email: 'f2two@example.com', password: 'password123' });

    seedCats = [
      { id: 'cat-f2-system', name: '系统猫', breed: '布偶猫', age: 2, traits: ['安静'], uploadedByUser: false },
      {
        id: 'cat-f2-user1',
        name: '用户一猫',
        breed: '橘猫',
        age: 1,
        traits: ['贪吃'],
        uploadedByUser: true,
        uploaderId: user1.user.id,
        uploaderName: 'F2 User One'
      },
      {
        id: 'cat-f2-user2',
        name: '用户二猫',
        breed: '蓝猫',
        age: 1,
        traits: ['胆小'],
        uploadedByUser: true,
        uploaderId: user2.user.id,
        uploaderName: 'F2 User Two'
      }
    ];

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      commentsFile: path.join(tempDir, 'comments.json'),
      seedData: seedCats,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads')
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

  function authHeader(token) {
    return { authorization: `Bearer ${token}` };
  }

  function assertNoUploaderId(data) {
    const items = Array.isArray(data) ? data : [data];
    for (const item of items) {
      assert.ok(item && typeof item === 'object');
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'uploaderId'), false);
    }
  }

  it('omits uploaderId from public list/detail and computes isOwner from the viewer', async () => {
    const anonymousList = await request('/api/cats?limit=100');
    assert.equal(anonymousList.response.status, 200);
    assertNoUploaderId(anonymousList.body.data);
    const anonUser1Cat = anonymousList.body.data.find((cat) => cat.id === 'cat-f2-user1');
    assert.equal(anonUser1Cat.isOwner, false);
    assert.equal(anonUser1Cat.uploaderName, 'F2 User One');

    const ownerList = await request('/api/cats?limit=100', { headers: authHeader(user1.token) });
    assert.equal(ownerList.response.status, 200);
    assertNoUploaderId(ownerList.body.data);
    assert.equal(ownerList.body.data.find((cat) => cat.id === 'cat-f2-user1').isOwner, true);
    assert.equal(ownerList.body.data.find((cat) => cat.id === 'cat-f2-user2').isOwner, false);
    assert.equal(ownerList.body.data.find((cat) => cat.id === 'cat-f2-system').isOwner, false);

    const anonymousDetail = await request('/api/cats/cat-f2-user1');
    assert.equal(anonymousDetail.response.status, 200);
    assertNoUploaderId(anonymousDetail.body.data);
    assert.equal(anonymousDetail.body.data.isOwner, false);

    const ownerDetail = await request('/api/cats/cat-f2-user1', { headers: authHeader(user1.token) });
    assert.equal(ownerDetail.response.status, 200);
    assertNoUploaderId(ownerDetail.body.data);
    assert.equal(ownerDetail.body.data.isOwner, true);

    const otherDetail = await request('/api/cats/cat-f2-user1', { headers: authHeader(user2.token) });
    assert.equal(otherDetail.response.status, 200);
    assertNoUploaderId(otherDetail.body.data);
    assert.equal(otherDetail.body.data.isOwner, false);

    const invalidTokenDetail = await request('/api/cats/cat-f2-user1', { headers: authHeader('not-a-real-token') });
    assert.equal(invalidTokenDetail.response.status, 200);
    assertNoUploaderId(invalidTokenDetail.body.data);
    assert.equal(invalidTokenDetail.body.data.isOwner, false);
  });

  it('omits uploaderId from create/update/stats/share responses and keeps ownership checks working', async () => {
    const created = await request('/api/cats', {
      method: 'POST',
      headers: authHeader(user1.token),
      body: JSON.stringify({
        name: '新建猫',
        breed: '橘猫',
        age: 1,
        traits: ['贪吃'],
        uploaderId: user2.user.id,
        uploaderName: '伪造上传者'
      })
    });
    assert.equal(created.response.status, 201);
    assertNoUploaderId(created.body.data);
    assert.equal(created.body.data.uploadedByUser, true);
    assert.equal(created.body.data.uploaderName, 'F2 User One');
    assert.equal(created.body.data.isOwner, true);
    const createdId = created.body.data.id;

    // 存储层仍保留内部 uploaderId：非所有者不能改/删，所有者可以
    const forbiddenEdit = await request(`/api/cats/${createdId}`, {
      method: 'PUT',
      headers: authHeader(user2.token),
      body: JSON.stringify({ name: '越权改名', breed: '橘猫', age: 1, traits: ['贪吃'] })
    });
    assert.equal(forbiddenEdit.response.status, 403);

    const forbiddenDelete = await request(`/api/cats/${createdId}`, {
      method: 'DELETE',
      headers: authHeader(user2.token)
    });
    assert.equal(forbiddenDelete.response.status, 403);

    const updated = await request(`/api/cats/${createdId}`, {
      method: 'PUT',
      headers: authHeader(user1.token),
      body: JSON.stringify({ name: '改名猫', breed: '橘猫', age: 2, traits: ['贪吃'] })
    });
    assert.equal(updated.response.status, 200);
    assertNoUploaderId(updated.body.data);
    assert.equal(updated.body.data.name, '改名猫');
    assert.equal(updated.body.data.isOwner, true);
    assert.equal(updated.body.data.uploaderName, 'F2 User One');

    const statsByOwner = await request(`/api/cats/${createdId}/stats`, {
      method: 'PATCH',
      headers: authHeader(user1.token),
      body: JSON.stringify({ likes: 1 })
    });
    assert.equal(statsByOwner.response.status, 200);
    assertNoUploaderId(statsByOwner.body.data);
    assert.equal(statsByOwner.body.data.isOwner, true);

    const shareByOther = await request(`/api/cats/${createdId}/share`, {
      method: 'PATCH',
      headers: authHeader(user2.token)
    });
    assert.equal(shareByOther.response.status, 200);
    assertNoUploaderId(shareByOther.body.data);
    assert.equal(shareByOther.body.data.isOwner, false);

    const deleted = await request(`/api/cats/${createdId}`, {
      method: 'DELETE',
      headers: authHeader(user1.token)
    });
    assert.equal(deleted.response.status, 200);
  });

  it('omits uploaderId from /api/users/me/cats and still scopes results to the current user', async () => {
    const mine = await request('/api/users/me/cats?limit=100', { headers: authHeader(user1.token) });
    assert.equal(mine.response.status, 200);
    assertNoUploaderId(mine.body.data);
    assert.deepEqual(mine.body.data.map((cat) => cat.id), ['cat-f2-user1']);
    assert.equal(mine.body.data[0].isOwner, true);
    assert.equal(mine.body.data[0].uploaderName, 'F2 User One');
  });

  it('does not leave frontend ownership checks depending on uploaderId', () => {
    const script = fs.readFileSync(path.join(__dirname, '..', '..', 'script.js'), 'utf8');
    assert.equal(script.includes('uploaderId'), false);
    assert.match(script, /isOwner:\s*typeof cat\.isOwner === 'boolean'/);
    assert.match(script, /c\.isOwner === true/);
  });
});
