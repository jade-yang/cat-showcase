const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('P2 follow-up: admin users query params', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p2-admin-'));
    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
      seedData: [],
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      bypassAuth: true
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    for (const username of ['alice', 'bob', 'carol']) {
      const registered = await request('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username,
          displayName: username,
          email: `${username}@example.com`,
          password: 'password123'
        })
      });
      assert.equal(registered.response.status, 201, `register ${username}`);
    }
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
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON 响应 */ }
    return { response, body, text };
  }

  it('handles duplicate keyword query params on admin users list', async () => {
    const { response, body } = await request('/api/admin/users?keyword=alice&keyword=bob');
    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(body.data.map((user) => user.username), ['alice']);
    assert.equal(body.pagination.total, 1);
  });

  it('handles duplicate and invalid sort query params on admin users list', async () => {
    const sorted = await request('/api/admin/users?sort=username-asc&sort=createdAt-desc');
    assert.equal(sorted.response.status, 200);
    assert.equal(sorted.body.success, true);
    const usernames = sorted.body.data.map((user) => user.username);
    const expected = [...usernames].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    assert.deepEqual(usernames, expected);
    assert.ok(usernames.length >= 4);

    const defaultList = await request('/api/admin/users');
    const invalid = await request('/api/admin/users?sort=a&sort=b');
    assert.equal(invalid.response.status, 200);
    assert.deepEqual(
      invalid.body.data.map((user) => user.id),
      defaultList.body.data.map((user) => user.id)
    );

    const missingOrder = await request('/api/admin/users?sort=username&sort=createdAt');
    assert.equal(missingOrder.response.status, 200);
    assert.deepEqual(
      missingOrder.body.data.map((user) => user.id),
      defaultList.body.data.map((user) => user.id)
    );
  });

  it('handles duplicate pagination query params on admin users list', async () => {
    const first = await request('/api/admin/users?limit=1&limit=2');
    assert.equal(first.response.status, 200);
    assert.equal(first.body.data.length, 1);
    assert.equal(first.body.pagination.limit, 1);
    assert.equal(first.body.pagination.offset, 0);

    const second = await request('/api/admin/users?limit=1&limit=2&offset=1&offset=3');
    assert.equal(second.response.status, 200);
    assert.equal(second.body.data.length, 1);
    assert.equal(second.body.pagination.limit, 1);
    assert.equal(second.body.pagination.offset, 1);
    assert.notEqual(second.body.data[0].id, first.body.data[0].id);
  });
});
