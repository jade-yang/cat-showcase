const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('WB-11: cat write payload must be a plain object', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb11-'));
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

  it('rejects array payloads on create and update', async () => {
    const arrayCreate = await request('/api/cats', {
      method: 'POST',
      body: JSON.stringify([{ name: 'x' }])
    });
    assert.equal(arrayCreate.response.status, 400);

    const created = await request('/api/cats', {
      method: 'POST',
      body: JSON.stringify({
        name: '数组测试猫',
        breed: '橘猫',
        age: 1,
        traits: ['安静'],
        img: ''
      })
    });
    assert.equal(created.response.status, 201);

    const arrayUpdate = await request(`/api/cats/${created.body.data.id}`, {
      method: 'PUT',
      body: JSON.stringify(['bad'])
    });
    assert.equal(arrayUpdate.response.status, 400);
  });
});
