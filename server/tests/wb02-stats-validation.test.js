const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { CatService, HttpError } = require('../services/catService');
const { createRateLimiter } = require('../middleware/rateLimit');

function seedCat(id) {
  return {
    id,
    name: '校验猫',
    breed: '橘猫',
    age: 1,
    traits: ['贪吃'],
    uploadedByUser: false,
    likes: 0,
    favorites: 0,
    shares: 0,
    views: 0,
    gameInteractions: 0
  };
}

describe('WB-02: strict stats validation and share body handling', () => {
  let tempDir;
  let catsFile;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb02-'));
    catsFile = path.join(tempDir, 'cats.json');
    fs.writeFileSync(catsFile, JSON.stringify([seedCat('cat-wb02')], null, 2));

    const app = createApp({
      dataFile: catsFile,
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
    return { response, body };
  }

  function stats(payload) {
    return request('/api/cats/cat-wb02/stats', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
  }

  it('rejects every invalid type, sign, magnitude, unknown field and empty payload with 400', async () => {
    const invalidPayloads = [
      {},
      { likes: 0 },
      { likes: -1 },
      { likes: 2 },
      { likes: 5 },
      { likes: '1' },
      { likes: true },
      { likes: 1.5 },
      { likes: null },
      { likes: [] },
      { likes: {} },
      { favorites: 0 },
      { favorites: -2 },
      { favorites: 2 },
      { favorites: '1' },
      { favorites: '-1' },
      { shares: -1 },
      { shares: 0 },
      { views: 0 },
      { views: 2 },
      { gameInteractions: 0 },
      { gameInteractions: -1 },
      { gameInteractions: 2 },
      { exp: 999 },
      { level: 2 },
      { title: '宇宙喵神' },
      { growthLevel: 6 },
      { growthTitle: 'x' },
      { likes: 1, exp: 999 },
      { likes: 1, views: 2 },
      { shares: 1, unknown: 1 }
    ];
    for (const payload of invalidPayloads) {
      const { response } = await stats(payload);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(payload)}`);
    }

    // 数组 / 非对象请求体同样拒绝
    const arrayBody = await request('/api/cats/cat-wb02/stats', {
      method: 'PATCH',
      body: JSON.stringify([{ likes: 1 }])
    });
    assert.equal(arrayBody.response.status, 400);
    const nullBody = await request('/api/cats/cat-wb02/stats', {
      method: 'PATCH',
      body: 'null'
    });
    assert.equal(nullBody.response.status, 400);

    // 任何非法请求都不能产生部分写入
    const detail = await request('/api/cats/cat-wb02');
    assert.equal(detail.body.data.likes, 0);
    assert.equal(detail.body.data.favorites, 0);
    assert.equal(detail.body.data.shares, 0);
    assert.equal(detail.body.data.views, 0);
    assert.equal(detail.body.data.gameInteractions, 0);
    assert.equal(detail.body.data.exp, 0);
  });

  it('rejects non-JSON numeric edge cases at the service boundary', () => {
    const service = new CatService({
      dataFile: path.join(tempDir, 'service-cats.json'),
      seedData: [seedCat('cat-service')]
    });
    for (const payload of [
      { likes: Number.NaN },
      { likes: Number.POSITIVE_INFINITY },
      { likes: Number.NEGATIVE_INFINITY },
      { likes: -0 },
      null,
      undefined,
      [{ likes: 1 }]
    ]) {
      assert.throws(
        () => service.patchStats('cat-service', payload, 'user-x'),
        (error) => error instanceof HttpError && error.status === 400
      );
    }
    assert.equal(service.getById('cat-service').likes, 0);
  });

  it('accepts only strict +1 increments and favorites -1 once favorited', async () => {
    const like = await stats({ likes: 1 });
    assert.equal(like.response.status, 200);
    assert.equal(like.body.data.likes, 1);

    const favorite = await stats({ favorites: 1 });
    assert.equal(favorite.response.status, 200);
    assert.equal(favorite.body.data.favorites, 1);
    const unfavorite = await stats({ favorites: -1 });
    assert.equal(unfavorite.response.status, 200);
    assert.equal(unfavorite.body.data.favorites, 0);

    const combo = await stats({ likes: 1, shares: 1, views: 1, gameInteractions: 1 });
    assert.equal(combo.response.status, 200);
    assert.equal(combo.body.data.shares, 1);
    assert.equal(combo.body.data.views, 1);
    assert.equal(combo.body.data.gameInteractions, 1);
  });

  it('rejects unexpected bodies on /share while allowing empty and {} bodies', async () => {
    for (const body of [{ likes: 1 }, { exp: 999 }, { shares: 1 }, [{ shares: 1 }]]) {
      const rejected = await request('/api/cats/cat-wb02/share', {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      assert.equal(rejected.response.status, 400, JSON.stringify(body));
    }

    const before = await request('/api/cats/cat-wb02');
    assert.equal(before.body.data.shares, 1);

    const emptyObject = await request('/api/cats/cat-wb02/share', {
      method: 'PATCH',
      body: JSON.stringify({})
    });
    assert.equal(emptyObject.response.status, 200);
    assert.equal(emptyObject.body.data.shares, 1);

    const noBody = await request('/api/cats/cat-wb02/share', { method: 'PATCH' });
    assert.equal(noBody.response.status, 200);
    assert.equal(noBody.body.data.shares, 1);
  });

  it('keeps 401 for anonymous requests and 429 rate limiting with Retry-After', async () => {
    const rateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb02-rate-'));
    const rateCats = path.join(rateDir, 'cats.json');
    fs.writeFileSync(rateCats, JSON.stringify([seedCat('cat-rate')], null, 2));
    const app = createApp({
      dataFile: rateCats,
      usersFile: path.join(rateDir, 'users.json'),
      commentsFile: path.join(rateDir, 'comments.json'),
      staticDir: rateDir,
      uploadDir: path.join(rateDir, 'uploads'),
      seedData: [],
      limiters: {
        stats: createRateLimiter({ windowMs: 60 * 1000, max: 2, message: '操作过于频繁，请稍后再试' })
      }
    });
    const rateServer = app.listen(0);
    await new Promise((resolve) => rateServer.once('listening', resolve));
    const rateUrl = `http://127.0.0.1:${rateServer.address().port}`;
    try {
      const anonymous = await fetch(`${rateUrl}/api/cats/cat-rate/stats`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ likes: 1 })
      });
      assert.equal(anonymous.status, 401);

      // bypassAuth=false 时匿名被 401 拦截且不消耗限流桶；使用普通注册用户通过认证
      const register = await fetch(`${rateUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'rateuser',
          displayName: 'rate',
          email: 'rate@example.com',
          password: 'password123'
        })
      });
      const registerBody = await register.json();
      const token = registerBody.data.token;
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
      const first = await fetch(`${rateUrl}/api/cats/cat-rate/stats`, {
        method: 'PATCH', headers, body: JSON.stringify({ likes: 1 })
      });
      assert.equal(first.status, 200);
      const second = await fetch(`${rateUrl}/api/cats/cat-rate/stats`, {
        method: 'PATCH', headers, body: JSON.stringify({ likes: 1 })
      });
      assert.equal(second.status, 200);
      const third = await fetch(`${rateUrl}/api/cats/cat-rate/stats`, {
        method: 'PATCH', headers, body: JSON.stringify({ likes: 1 })
      });
      assert.equal(third.status, 429);
      assert.ok(Number(third.headers.get('retry-after')) >= 1);
    } finally {
      await new Promise((resolve, reject) => rateServer.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(rateDir, { recursive: true, force: true });
    }
  });
});
