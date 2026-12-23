const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { CatService } = require('../services/catService');

describe('WB-01: per-user interaction ledger and server-side EXP', () => {
  let tempDir;
  let catsFile;
  let interactionsFile;
  let server;
  let baseUrl;
  let user1;
  let user2;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb01-'));
    catsFile = path.join(tempDir, 'cats.json');
    interactionsFile = path.join(tempDir, 'interactions.json');
    fs.writeFileSync(catsFile, JSON.stringify([
      {
        id: 'cat-wb01',
        name: '账本猫',
        breed: '橘猫',
        age: 1,
        traits: ['贪吃'],
        uploadedByUser: false,
        likes: 0,
        favorites: 0,
        shares: 0,
        views: 0,
        gameInteractions: 0
      }
    ], null, 2));

    const app = createApp({
      dataFile: catsFile,
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
      interactionsFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: []
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    user1 = await register('wb01alice');
    user2 = await register('wb01bob');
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
    return { token: body.data.token, id: body.data.user.id };
  }

  function stats(token, payload) {
    return request('/api/cats/cat-wb01/stats', {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    });
  }

  function share(token) {
    return request('/api/cats/cat-wb01/share', {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}` }
    });
  }

  it('counts likes once per user per cat and keeps EXP/level unchanged on repeats', async () => {
    const first = await stats(user1.token, { likes: 1 });
    assert.equal(first.response.status, 200);
    assert.equal(first.body.data.likes, 1);
    assert.equal(first.body.data.exp, 5);
    const levelAfterFirst = first.body.data.level;

    const repeated = await stats(user1.token, { likes: 1 });
    assert.equal(repeated.response.status, 200);
    assert.equal(repeated.body.data.likes, 1);
    assert.equal(repeated.body.data.exp, 5);
    assert.equal(repeated.body.data.level, levelAfterFirst);

    const secondUser = await stats(user2.token, { likes: 1 });
    assert.equal(secondUser.response.status, 200);
    assert.equal(secondUser.body.data.likes, 2);
    assert.equal(secondUser.body.data.exp, 10);
  });

  it('handles favorites +1/-1 per user with idempotent repeats', async () => {
    const offBeforeOn = await stats(user1.token, { favorites: -1 });
    assert.equal(offBeforeOn.response.status, 200);
    assert.equal(offBeforeOn.body.data.favorites, 0);

    const on = await stats(user1.token, { favorites: 1 });
    assert.equal(on.response.status, 200);
    assert.equal(on.body.data.favorites, 1);
    assert.equal(on.body.data.exp, 10 + 10);

    const onAgain = await stats(user1.token, { favorites: 1 });
    assert.equal(onAgain.response.status, 200);
    assert.equal(onAgain.body.data.favorites, 1);
    assert.equal(onAgain.body.data.exp, 20);

    const off = await stats(user1.token, { favorites: -1 });
    assert.equal(off.response.status, 200);
    assert.equal(off.body.data.favorites, 0);
    assert.equal(off.body.data.exp, 10);

    const offAgain = await stats(user1.token, { favorites: -1 });
    assert.equal(offAgain.response.status, 200);
    assert.equal(offAgain.body.data.favorites, 0);

    const other = await stats(user2.token, { favorites: 1 });
    assert.equal(other.response.status, 200);
    assert.equal(other.body.data.favorites, 1);
  });

  it('counts views and game interactions once per user per cat', async () => {
    const view = await stats(user1.token, { views: 1 });
    assert.equal(view.response.status, 200);
    assert.equal(view.body.data.views, 1);
    const viewAgain = await stats(user1.token, { views: 1 });
    assert.equal(viewAgain.response.status, 200);
    assert.equal(viewAgain.body.data.views, 1);
    const viewOther = await stats(user2.token, { views: 1 });
    assert.equal(viewOther.body.data.views, 2);

    const game = await stats(user1.token, { gameInteractions: 1 });
    assert.equal(game.response.status, 200);
    assert.equal(game.body.data.gameInteractions, 1);
    const gameAgain = await stats(user1.token, { gameInteractions: 1 });
    assert.equal(gameAgain.response.status, 200);
    assert.equal(gameAgain.body.data.gameInteractions, 1);
    const gameOther = await stats(user2.token, { gameInteractions: 1 });
    assert.equal(gameOther.body.data.gameInteractions, 2);
  });

  it('shares one per-user ledger between /share and /stats shares:+1', async () => {
    const shareOnce = await share(user1.token);
    assert.equal(shareOnce.response.status, 200);
    assert.equal(shareOnce.body.data.shares, 1);
    const expAfterShare = shareOnce.body.data.exp;

    const shareAgain = await share(user1.token);
    assert.equal(shareAgain.response.status, 200);
    assert.equal(shareAgain.body.data.shares, 1);
    assert.equal(shareAgain.body.data.exp, expAfterShare);

    const statsShare = await stats(user1.token, { shares: 1 });
    assert.equal(statsShare.response.status, 200);
    assert.equal(statsShare.body.data.shares, 1);
    assert.equal(statsShare.body.data.exp, expAfterShare);

    const otherShare = await share(user2.token);
    assert.equal(otherShare.response.status, 200);
    assert.equal(otherShare.body.data.shares, 2);
  });

  it('keeps ledger writes atomic under concurrent requests from the same user', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => stats(user1.token, { likes: 1, views: 1 }))
    );
    assert.ok(results.every(({ response }) => response.status === 200));
    const detail = await request('/api/cats/cat-wb01');
    assert.equal(detail.response.status, 200);
    assert.equal(detail.body.data.likes, 2);
    assert.equal(detail.body.data.views, 2);
    assert.equal(fs.readdirSync(tempDir).filter((name) => name.endsWith('.tmp')).length, 0);
  });

  it('persists the ledger so a fresh service instance still deduplicates', async () => {
    assert.equal(fs.existsSync(interactionsFile), true);
    const stored = JSON.parse(fs.readFileSync(interactionsFile, 'utf8'));
    assert.ok(stored['cat-wb01']);
    assert.ok(stored['cat-wb01'][user1.id]);

    const before = await request('/api/cats/cat-wb01');
    const beforeExp = before.body.data.exp;
    const service = new CatService({ dataFile: catsFile, seedData: [] });
    const unchanged = service.patchStats('cat-wb01', { likes: 1 }, user1.id);
    assert.equal(unchanged.likes, before.body.data.likes);
    assert.equal(unchanged.exp, beforeExp);
  });
});
