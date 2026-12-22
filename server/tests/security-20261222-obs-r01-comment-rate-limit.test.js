const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { createRateLimiter, accountRateLimitKey } = require('../middleware/rateLimit');

function makeRequest(baseUrl) {
  return async function request(pathname, options = {}) {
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
  };
}

async function register(request, username) {
  const result = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      username,
      displayName: username.toUpperCase(),
      email: `${username}@example.com`,
      password: 'password123'
    })
  });
  assert.equal(result.response.status, 201);
  return result.body.data;
}

async function startApp(options) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-obsr01-'));
  const app = createApp({
    dataFile: path.join(tempDir, 'cats.json'),
    usersFile: path.join(tempDir, 'users.json'),
    commentsFile: path.join(tempDir, 'comments.json'),
    seedData: [{ id: 'cat-obsr01', name: '限流猫', breed: '橘猫', age: 1, traits: ['贪吃'], uploadedByUser: false }],
    staticDir: tempDir,
    uploadDir: path.join(tempDir, 'uploads'),
    ...options
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    tempDir,
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`
  };
}

async function stopApp({ tempDir, server }) {
  if (server) {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
}

describe('OBS-R-01: comment POST rate limiting', () => {
  describe('default limits', () => {
    let app;
    let request;

    before(async () => {
      app = await startApp();
      request = makeRequest(app.baseUrl);
    });

    after(async () => {
      await stopApp(app);
    });

    it('allows 10 comments per minute per user, then returns 429 with Retry-After without blocking reads or other users', async () => {
      const user1 = await register(request, 'commenterone');
      const user2 = await register(request, 'commentertwo');
      const auth1 = { authorization: `Bearer ${user1.token}` };
      const auth2 = { authorization: `Bearer ${user2.token}` };

      for (let i = 1; i <= 10; i += 1) {
        const posted = await request('/api/cats/cat-obsr01/comments', {
          method: 'POST',
          headers: auth1,
          body: JSON.stringify({ content: `评论 ${i}` })
        });
        assert.equal(posted.response.status, 201, `comment ${i}`);
      }

      const limited = await request('/api/cats/cat-obsr01/comments', {
        method: 'POST',
        headers: auth1,
        body: JSON.stringify({ content: '第 11 条' })
      });
      assert.equal(limited.response.status, 429);
      assert.equal(limited.body.success, false);
      assert.equal(limited.body.message, '评论过于频繁，请稍后再试');
      const retryAfter = Number(limited.response.headers.get('retry-after'));
      assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);

      // 读取评论不受限流影响
      const list = await request('/api/cats/cat-obsr01/comments');
      assert.equal(list.response.status, 200);
      assert.equal(list.body.data.length, 10);

      // 其他用户使用独立限流桶
      const otherUser = await request('/api/cats/cat-obsr01/comments', {
        method: 'POST',
        headers: auth2,
        body: JSON.stringify({ content: '另一个用户的评论' })
      });
      assert.equal(otherUser.response.status, 201);

      // 未登录请求仍是 401，不暴露限流细节
      const anonymous = await request('/api/cats/cat-obsr01/comments', {
        method: 'POST',
        body: JSON.stringify({ content: '匿名评论' })
      });
      assert.equal(anonymous.response.status, 401);
    });
  });

  describe('recovery after window', () => {
    let app;
    let request;

    before(async () => {
      const limiters = {
        register: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 }),
        loginIp: createRateLimiter({ windowMs: 15 * 60 * 1000, max: 100 }),
        loginAccount: createRateLimiter({
          windowMs: 15 * 60 * 1000,
          max: 100,
          keyGenerator: accountRateLimitKey
        }),
        stats: createRateLimiter({ windowMs: 60 * 1000, max: 120 }),
        upload: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 30 }),
        comments: createRateLimiter({
          windowMs: 80,
          max: 2,
          message: '评论过于频繁，请稍后再试',
          keyGenerator: (req) => (req.user && req.user.id) || req.ip || 'unknown'
        })
      };
      app = await startApp({ limiters });
      request = makeRequest(app.baseUrl);
    });

    after(async () => {
      await stopApp(app);
    });

    it('rejects rapid posts, then allows posting again once the window passes', async () => {
      const user = await register(request, 'recoveryuser');
      const headers = { authorization: `Bearer ${user.token}` };

      for (let i = 1; i <= 2; i += 1) {
        const posted = await request('/api/cats/cat-obsr01/comments', {
          method: 'POST',
          headers,
          body: JSON.stringify({ content: `窗口内 ${i}` })
        });
        assert.equal(posted.response.status, 201);
      }

      const limited = await request('/api/cats/cat-obsr01/comments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ content: '超过上限' })
      });
      assert.equal(limited.response.status, 429);
      assert.ok(limited.response.headers.get('retry-after'));

      await new Promise((resolve) => setTimeout(resolve, 120));

      const recovered = await request('/api/cats/cat-obsr01/comments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ content: '窗口重置后' })
      });
      assert.equal(recovered.response.status, 201);
    });
  });
});
