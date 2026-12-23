const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { paginateList, MAX_LIMIT, DEFAULT_LIMIT } = require('../utils/pagination');

describe('WB-05: pagination parameter bounds', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb05-'));
    const cats = Array.from({ length: 150 }, (_, index) => ({
      id: `cat-wb05-${String(index).padStart(3, '0')}`,
      name: `分页猫${index}`,
      breed: '橘猫',
      age: 1,
      traits: ['贪吃'],
      uploadedByUser: true,
      uploaderId: 'bypass-admin',
      likes: index,
      createdAt: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`
    }));
    const users = [
      {
        id: 'user-wb05-admin',
        username: 'admin',
        displayName: 'Admin',
        email: 'admin@example.com',
        passwordHash: 'x:y',
        role: 'admin',
        mustChangePassword: true,
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      ...Array.from({ length: 119 }, (_, index) => ({
        id: `user-wb05-${String(index).padStart(3, '0')}`,
        username: `wb05user${index}`,
        displayName: `WB05 ${index}`,
        email: `wb05user${index}@example.com`,
        passwordHash: 'x:y',
        role: 'user',
        createdAt: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`
      }))
    ];

    const usersFile = path.join(tempDir, 'users.json');
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile,
      commentsFile: path.join(tempDir, 'comments.json'),
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: cats,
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

  async function getJson(pathname) {
    const response = await fetch(`${baseUrl}${pathname}`);
    const body = await response.json();
    return { response, body };
  }

  it('caps limit at MAX_LIMIT on every paginated endpoint', async () => {
    assert.equal(MAX_LIMIT, 100);
    assert.equal(DEFAULT_LIMIT, 100);

    const cats = await getJson('/api/cats?limit=999999');
    assert.equal(cats.response.status, 200);
    assert.equal(cats.body.data.length, 100);
    assert.equal(cats.body.pagination.limit, 100);
    assert.equal(cats.body.pagination.total, 150);
    assert.equal(cats.body.pagination.hasMore, true);

    const catsPage2 = await getJson('/api/cats?limit=999999&offset=100');
    assert.equal(catsPage2.body.data.length, 50);
    assert.equal(catsPage2.body.pagination.limit, 100);
    assert.equal(catsPage2.body.pagination.offset, 100);
    assert.equal(catsPage2.body.pagination.hasMore, false);

    const mine = await getJson('/api/users/me/cats?limit=999999');
    assert.equal(mine.response.status, 200);
    assert.equal(mine.body.data.length, 100);
    assert.equal(mine.body.pagination.limit, 100);
    assert.equal(mine.body.pagination.total, 150);

    const adminCats = await getJson('/api/admin/cats?limit=999999');
    assert.equal(adminCats.response.status, 200);
    assert.equal(adminCats.body.data.length, 100);
    assert.equal(adminCats.body.pagination.limit, 100);
    assert.equal(adminCats.body.pagination.total, 150);

    const adminUsers = await getJson('/api/admin/users?limit=999999');
    assert.equal(adminUsers.response.status, 200);
    assert.equal(adminUsers.body.data.length, 100);
    assert.equal(adminUsers.body.pagination.limit, 100);
    assert.equal(adminUsers.body.pagination.total, 120);
  });

  it('safely falls back or clamps malformed, negative, duplicate and array query values', async () => {
    const cases = [
      ['limit=-1', 100, 100, 0],
      ['limit=abc', 100, 100, 0],
      ['limit=1.5', 100, 100, 0],
      ['limit=NaN', 100, 100, 0],
      ['limit=1e309', 100, 100, 0],
      ['limit=1&limit=2', 1, 1, 0],
      ['limit=abc&limit=2', 100, 100, 0],
      ['offset=-1', 100, 100, 0],
      ['offset=abc', 100, 100, 0],
      ['offset=1e20', 100, 100, 0],
      ['limit=999999&offset=999999', 0, 100, 999999]
    ];
    for (const [query, expectedLength, expectedLimit, expectedOffset] of cases) {
      const { response, body } = await getJson(`/api/cats?${query}`);
      assert.equal(response.status, 200, query);
      assert.equal(body.data.length, expectedLength, query);
      assert.equal(body.pagination.limit, expectedLimit, query);
      assert.equal(body.pagination.offset, expectedOffset, query);
    }

    const admin = await getJson('/api/admin/users?limit=1&limit=2&offset=1&offset=3');
    assert.equal(admin.response.status, 200);
    assert.equal(admin.body.pagination.limit, 1);
    assert.equal(admin.body.pagination.offset, 1);
    assert.equal(admin.body.data.length, 1);

    const comments = await getJson('/api/cats/cat-wb05-000/comments?limit=999999&offset=-1');
    assert.equal(comments.response.status, 200);
    assert.ok(Array.isArray(comments.body.data));
  });

  it('returns consistent metadata for direct paginateList calls', () => {
    const items = Array.from({ length: 120 }, (_, index) => index);
    const page = paginateList(items, { limit: '999999', offset: ['2', '9'] });
    assert.equal(page.items.length, 100);
    assert.deepEqual(page.pagination, { limit: 100, offset: 2, total: 120, hasMore: true });
    const huge = paginateList(items, { limit: Number.MAX_SAFE_INTEGER + 10, offset: -5 });
    assert.equal(huge.items.length, 100);
    assert.equal(huge.pagination.offset, 0);
  });
});
