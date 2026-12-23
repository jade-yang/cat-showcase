const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');
const { CatService, isValidImageReference } = require('../services/catService');

const ROOT = path.join(__dirname, '..', '..');

describe('WB-06: HTML output encoding and strict image URL validation', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb06-'));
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

  function validCatPayload(overrides = {}) {
    return {
      name: '编码猫',
      breed: '橘猫',
      age: 2,
      traits: ['粘人'],
      favorite: '毛线球',
      desc: '普通描述。',
      img: 'https://example.com/cat.jpg',
      ...overrides
    };
  }

  it('validates image references strictly with new URL and allowlists', () => {
    const valid = [
      'https://example.com/cat.jpg',
      'http://example.com/cat.png?x=1&y=2',
      '/uploads/1797916958755-a8d386cf53a7.webp',
      '/uploads/cat.png',
      'data:image/png;base64,iVBORw0KGgo=',
      'data:image/jpeg;base64,/9j/4AAQ',
      'data:image/jpg;base64,/9j/4AAQ',
      'data:image/webp;base64,UklGRg=='
    ];
    for (const value of valid) {
      assert.equal(isValidImageReference(value), true, `expected valid: ${value}`);
    }

    const invalid = [
      '',
      '   ',
      ' https://example.com/cat.jpg',
      'https://example.com/cat.jpg ',
      'https://example.com/cat.jpg\n',
      'https://example.com/cat.jpg\t',
      'https://example.com/cat\u0001.jpg',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'data:text/html;base64,PHNjcmlwdD4=',
      'data:image/gif;base64,AAAA',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'vbscript:msgbox(1)',
      '//evil.example/cat.jpg',
      'ftp://example.com/cat.jpg',
      'http://',
      'https://evil.example/x" onerror=alert(1)',
      'https://evil.example/x\' onerror=alert(1)',
      'https://evil.example/<script>',
      'https://evil.example/`x`',
      'https://evil.example\\x',
      '/uploads/../users.json',
      '/uploads/..',
      '/uploads/.hidden',
      '/uploads/a/b.png',
      '/uploads/',
      '/uploads/a..b.webp',
      'https://example.com/' + 'a'.repeat(2100),
      'data:image/png;base64,' + 'A'.repeat(1_600_000),
      null,
      undefined,
      123
    ];
    for (const value of invalid) {
      assert.equal(isValidImageReference(value), false, `expected invalid: ${String(value).slice(0, 80)}`);
    }
  });

  it('rejects malicious images on create and update while accepting valid references', async () => {
    const created = await request('/api/cats', {
      method: 'POST',
      body: JSON.stringify(validCatPayload({
        img: 'data:image/png;base64,iVBORw0KGgo=',
        imgAlt: 'javascript:alert(1)'
      }))
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.data.img, 'data:image/png;base64,iVBORw0KGgo=');
    // imgAlt 不可由客户端直接设置，始终由合法 img 派生
    assert.equal(created.body.data.imgAlt, 'data:image/png;base64,iVBORw0KGgo=');
    const id = created.body.data.id;

    for (const img of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,PHNjcmlwdD4=',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      '//evil.example/x.png',
      'https://evil.example/x" onerror=alert(1)',
      '/uploads/../users.json',
      ' https://example.com/cat.jpg',
      'https://example.com/cat.jpg\n',
      'https://example.com/' + 'a'.repeat(2100)
    ]) {
      const bad = await request(`/api/cats/${id}`, {
        method: 'PUT',
        body: JSON.stringify(validCatPayload({ img }))
      });
      assert.equal(bad.response.status, 400, img.slice(0, 60));
    }

    const updated = await request(`/api/cats/${id}`, {
      method: 'PUT',
      body: JSON.stringify(validCatPayload({ img: '/uploads/1797916958755-a8d386cf53a7.webp' }))
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.body.data.img, '/uploads/1797916958755-a8d386cf53a7.webp');
  });

  it('rejects HTML markup in cat, comment and user inputs while preserving normal text', async () => {
    const xssValues = [
      '<img src=x onerror=alert(1)>',
      '<script>alert(2)</script>',
      '<svg onload=alert(4)>',
      '<b>bold</b>',
      '</div><!-- x -->'
    ];
    for (const payload of xssValues) {
      const cat = await request('/api/cats', {
        method: 'POST',
        body: JSON.stringify(validCatPayload({ name: payload }))
      });
      assert.equal(cat.response.status, 400, `name: ${payload}`);
    }
    for (const field of ['breed', 'favorite', 'desc']) {
      const cat = await request('/api/cats', {
        method: 'POST',
        body: JSON.stringify(validCatPayload({ [field]: '<script>alert(1)</script>' }))
      });
      assert.equal(cat.response.status, 400, field);
    }
    const traitCat = await request('/api/cats', {
      method: 'POST',
      body: JSON.stringify(validCatPayload({ traits: ['正常', '<svg onload=alert(1)>'] }))
    });
    assert.equal(traitCat.response.status, 400);

    const normal = await request('/api/cats', {
      method: 'POST',
      body: JSON.stringify(validCatPayload({
        name: '小猫咪 <3 "quote" \'single\'',
        breed: '橘猫 & 白猫',
        traits: ['1 < 2', 'a > b', '中文标签'],
        favorite: 'x" onmouseover=alert(3)',
        desc: '普通中文、引号"、单引号\'、& 符号、emoji 🐱 和 1 < 2。'
      }))
    });
    assert.equal(normal.response.status, 201);
    assert.equal(normal.body.data.name, '小猫咪 <3 "quote" \'single\'');
    const catId = normal.body.data.id;

    const badComment = await request(`/api/cats/${catId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content: '<img src=x onerror=alert(6)>' })
    });
    assert.equal(badComment.response.status, 400);

    const goodComment = await request(`/api/cats/${catId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content: '中文评论，带 "引号" 和 1 < 2 🐱' })
    });
    assert.equal(goodComment.response.status, 201);
    assert.equal(goodComment.body.data.content, '中文评论，带 "引号" 和 1 < 2 🐱');

    const badRegister = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: '<script>x</script>',
        displayName: 'bad',
        email: 'wb06bad@example.com',
        password: 'password123'
      })
    });
    assert.equal(badRegister.response.status, 400);

    const badDisplay = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'wb06good',
        displayName: '<img src=x onerror=alert(1)>',
        email: 'wb06good@example.com',
        password: 'password123'
      })
    });
    assert.equal(badDisplay.response.status, 400);

    const goodRegister = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'wb06good',
        displayName: '中文昵称 "引号" & 1 < 2',
        email: 'wb06good@example.com',
        password: 'password123'
      })
    });
    assert.equal(goodRegister.response.status, 201);
    assert.equal(goodRegister.body.data.user.displayName, '中文昵称 "引号" & 1 < 2');
    const targetId = goodRegister.body.data.user.id;

    const badAdminDisplay = await request(`/api/admin/users/${targetId}`, {
      method: 'PUT',
      body: JSON.stringify({ displayName: '<svg onload=alert(1)>' })
    });
    assert.equal(badAdminDisplay.response.status, 400);
  });

  it('replaces legacy invalid img/imgAlt during normalization', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb06-normalize-'));
    try {
      const service = new CatService({ dataFile: path.join(dir, 'cats.json'), seedData: [] });
      const normalized = service.normalizeCat({
        id: 'cat-legacy',
        name: '旧数据',
        breed: '橘猫',
        img: 'javascript:alert(1)',
        imgAlt: 'data:image/svg+xml;base64,PHN2Zz4='
      });
      assert.match(normalized.img, /^https:\/\/placehold\.co\//);
      assert.equal(normalized.imgAlt, normalized.img);

      const kept = service.normalizeCat({
        id: 'cat-legacy-2',
        name: '旧数据2',
        breed: '橘猫',
        img: 'https://example.com/ok.jpg',
        imgAlt: 'https://example.com/alt.jpg'
      });
      assert.equal(kept.img, 'https://example.com/ok.jpg');
      assert.equal(kept.imgAlt, 'https://example.com/alt.jpg');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps frontend render sinks escaped (static assertions)', () => {
    const script = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    const comments = fs.readFileSync(path.join(ROOT, 'comments.js'), 'utf8');
    const admin = fs.readFileSync(path.join(ROOT, 'admin.js'), 'utf8');
    const play = fs.readFileSync(path.join(ROOT, 'play.js'), 'utf8');
    const auth = fs.readFileSync(path.join(ROOT, 'auth.js'), 'utf8');

    assert.match(script, /function escapeHTML\(value\)/);
    assert.match(script, /escapeHTML\(cat\.name\)/);
    assert.match(script, /escapeHTML\(cat\.desc \|\| '暂无描述'\)/);
    assert.match(script, /escapeHTML\(cat\.favorite \|\| '未知'\)/);
    assert.match(script, /escapeHTML\(trait\)/);

    assert.match(comments, /escapeHTML\(c\.content\)/);
    assert.match(comments, /escapeHTML\(c\.displayName \|\| c\.username\)/);
    assert.match(comments, /escapeHTML\(c\.id\)/);
    assert.match(comments, /escapeHTML\(timeStr\)/);

    assert.match(admin, /function esc\(text\)/);
    assert.match(admin, /esc\(cat\.name\)/);
    assert.match(admin, /esc\(u\.username\)/);
    assert.match(admin, /esc\(u\.displayName/);
    assert.match(admin, /esc\(u\.email\)/);

    assert.match(play, /function escapeText\(value\)/);
    assert.match(play, /escapeText\(cat\.name\)/);
    assert.match(play, /escapeText\(cat\.breed\)/);
    assert.match(play, /escapeText\(trait\)/);

    assert.match(auth, /escapeHTML\(currentUser\.displayName \|\| currentUser\.username\)/);

    // 不再存在将用户可控内容直接拼进 innerHTML 的已知旧写法
    assert.doesNotMatch(comments, /'<div class="comment-item" id="comment-' \+ c\.id/);
    assert.doesNotMatch(comments, /'<span class="comment-time">' \+ timeStr/);
  });
});
