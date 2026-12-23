const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('WB-09: admin input type and length validation', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb09-'));
    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: [],
      bypassAuth: true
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
    return { response, body, text };
  }

  async function register(username) {
    const res = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username,
        displayName: username,
        email: `${username}@example.com`,
        password: 'password123'
      })
    });
    assert.equal(res.response.status, 201);
    return res.body.data.user;
  }

  it('validates admin password endpoint input types and lengths without 500s', async () => {
    const target = await register('wb09target');

    const changeCases = [
      { oldPassword: 123, newPassword: 'abcdef', confirmPassword: 'abcdef' },
      { oldPassword: 'old', newPassword: ['abcdef'], confirmPassword: ['abcdef'] },
      { oldPassword: 'old', newPassword: 'a'.repeat(129), confirmPassword: 'a'.repeat(129) },
      { oldPassword: { x: 1 }, newPassword: 'abcdef', confirmPassword: 'abcdef' }
    ];
    for (const body of changeCases) {
      const res = await request('/api/admin/change-password', {
        method: 'PUT',
        body: JSON.stringify(body)
      });
      assert.equal(res.response.status, 400, JSON.stringify(body));
    }

    const resetCases = [
      { newPassword: 123, confirmPassword: 123 },
      { newPassword: ['abcdef'], confirmPassword: ['abcdef'] },
      { newPassword: 'a'.repeat(129), confirmPassword: 'a'.repeat(129) },
      { newPassword: 'abcdef', confirmPassword: 123 }
    ];
    for (const body of resetCases) {
      const res = await request(`/api/admin/users/${target.id}/reset-password`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      assert.equal(res.response.status, 400, JSON.stringify(body));
    }

    const validReset = await request(`/api/admin/users/${target.id}/reset-password`, {
      method: 'PATCH',
      body: JSON.stringify({ newPassword: 'newpassword123', confirmPassword: 'newpassword123' })
    });
    assert.equal(validReset.response.status, 200);
  });

  it('validates admin user edit fields without 500s', async () => {
    const target = await register('wb09edit');

    const badEmailType = await request(`/api/admin/users/${target.id}`, {
      method: 'PUT',
      body: JSON.stringify({ email: 123 })
    });
    assert.equal(badEmailType.response.status, 400);
    const badEmailLength = await request(`/api/admin/users/${target.id}`, {
      method: 'PUT',
      body: JSON.stringify({ email: `${'a'.repeat(250)}@example.com` })
    });
    assert.equal(badEmailLength.response.status, 400);
    const badDisplayType = await request(`/api/admin/users/${target.id}`, {
      method: 'PUT',
      body: JSON.stringify({ displayName: 123 })
    });
    assert.equal(badDisplayType.response.status, 400);
    const goodEdit = await request(`/api/admin/users/${target.id}`, {
      method: 'PUT',
      body: JSON.stringify({ displayName: '新昵称', email: 'wb09edit2@example.com' })
    });
    assert.equal(goodEdit.response.status, 200);
    assert.equal(goodEdit.body.data.displayName, '新昵称');
  });
});
