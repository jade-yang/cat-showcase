const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

describe('P2 follow-up: stored upload errors', () => {
  let tempDir;
  let uploadDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-p2-uploads-'));
    uploadDir = path.join(tempDir, 'uploads');
    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
      seedData: [],
      staticDir: tempDir,
      uploadDir,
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

  async function request(pathname) {
    const response = await fetch(`${baseUrl}${pathname}`);
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON 响应 */ }
    return { response, body, text };
  }

  it('returns generic 404 JSON for missing stored uploads without leaking paths', async () => {
    for (const pathname of ['/uploads/missing-file.png', '/uploads/nested/missing-file.webp']) {
      const { response, body, text } = await request(pathname);
      assert.equal(response.status, 404, pathname);
      assert.deepEqual(body, { success: false, message: '资源不存在' });
      assert.doesNotMatch(text, /ENOENT/i);
      assert.equal(text.includes(tempDir), false);
      assert.equal(text.includes(uploadDir), false);
      assert.doesNotMatch(text, /[A-Za-z]:[\\/]/);
    }
  });

  it('does not leak framework error details for denied static dotfiles', async () => {
    const { response, body, text } = await request('/uploads/.hidden');
    assert.equal(response.status, 403);
    assert.equal(body.message, '没有权限');
    assert.doesNotMatch(text, /Forbidden|ENOENT/i);
    assert.equal(text.includes(tempDir), false);
  });
});
