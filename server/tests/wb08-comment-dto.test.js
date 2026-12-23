const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('WB-08: comment DTO hides author user IDs', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb08-'));
    const catsFile = path.join(tempDir, 'cats.json');
    fs.writeFileSync(catsFile, JSON.stringify([
      { id: 'cat-wb08', name: '审计猫', breed: '橘猫', age: 1, traits: ['安静'], uploadedByUser: false }
    ], null, 2));
    const app = createApp({
      dataFile: catsFile,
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
    const { response, body } = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username,
        displayName: username,
        email: `${username}@example.com`,
        password: 'password123'
      })
    });
    assert.equal(response.status, 201);
    return body.data;
  }

  it('omits internal userId from comments and computes isOwner for the viewer', async () => {
    const owner = await register('wb08owner');
    const other = await register('wb08other');
    const ownerHeaders = { authorization: `Bearer ${owner.token}` };
    const otherHeaders = { authorization: `Bearer ${other.token}` };

    const posted = await request('/api/cats/cat-wb08/comments', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ content: '评论内容' })
    });
    assert.equal(posted.response.status, 201);
    assert.equal('userId' in posted.body.data, false);
    assert.equal(posted.body.data.isOwner, true);
    const commentId = posted.body.data.id;

    const anonymous = await request('/api/cats/cat-wb08/comments');
    assert.equal(anonymous.response.status, 200);
    assert.equal(anonymous.body.data.length, 1);
    assert.equal('userId' in anonymous.body.data[0], false);
    assert.equal(anonymous.body.data[0].isOwner, false);

    const ownerList = await request('/api/cats/cat-wb08/comments', { headers: ownerHeaders });
    assert.equal(ownerList.body.data[0].isOwner, true);
    const otherList = await request('/api/cats/cat-wb08/comments', { headers: otherHeaders });
    assert.equal(otherList.body.data[0].isOwner, false);

    const forbidden = await request(`/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: otherHeaders
    });
    assert.equal(forbidden.response.status, 403);
    const deleted = await request(`/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: ownerHeaders
    });
    assert.equal(deleted.response.status, 200);
  });
});
