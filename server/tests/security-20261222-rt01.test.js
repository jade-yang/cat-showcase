const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp, resolveTrustProxySetting } = require('../server');
const { createRateLimiter, accountRateLimitKey, accountKeyFor } = require('../middleware/rateLimit');

function requestJson(baseUrl, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const payload = options.body === undefined
      ? null
      : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    const headers = { ...(options.headers || {}) };
    if (payload !== null) {
      headers['content-type'] = headers['content-type'] || 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(text); } catch (e) { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body, text });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function makeMockResponse() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(name, value) { headers[name.toLowerCase()] = String(value); },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

describe('RT-20261222-01 unit: account key & trust proxy parsing', () => {
  it('uses a normalized, irreversible account-only digest key', () => {
    const keyByEmail = accountRateLimitKey({
      ip: '198.51.100.1',
      headers: { 'x-forwarded-for': '203.0.113.1' },
      body: { email: '  Victim@Example.COM ' }
    });
    const keyByUsername = accountRateLimitKey({
      ip: '203.0.113.99',
      headers: { 'x-forwarded-for': '203.0.113.88, 203.0.113.77' },
      body: { username: 'victim@example.com' }
    });

    assert.equal(keyByEmail, keyByUsername);
    assert.match(keyByEmail, /^acct:unknown:[a-f0-9]{64}$/);
    assert.equal(keyByEmail.includes('victim'), false);
    assert.equal(keyByEmail.includes('example'), false);
  });

  it('keeps existing-account and unknown-account key namespaces separate', () => {
    const userKey = accountKeyFor({ userId: 'user_abc123' });
    const unknownKey = accountKeyFor({ credential: 'user_abc123' });

    assert.match(userKey, /^acct:user:[a-f0-9]{64}$/);
    assert.match(unknownKey, /^acct:unknown:[a-f0-9]{64}$/);
    assert.notEqual(userKey, unknownKey);
    assert.equal(userKey.includes('user_abc123'), false);
    assert.equal(unknownKey.includes('user_abc123'), false);
  });

  it('prefers the canonical resolved account key attached to the request', () => {
    const canonicalKey = accountKeyFor({ userId: 'user_abc123' });
    const key = accountRateLimitKey({
      loginAccountKey: canonicalKey,
      body: { email: 'someone@example.com' }
    });
    assert.equal(key, canonicalKey);
  });

  it('parses TRUST_PROXY safely (no numeric-string fallback surprises)', () => {
    assert.equal(resolveTrustProxySetting(undefined), undefined);
    assert.equal(resolveTrustProxySetting(''), undefined);
    assert.equal(resolveTrustProxySetting('true'), 1);
    assert.equal(resolveTrustProxySetting('false'), false);
    assert.equal(resolveTrustProxySetting('1'), 1);
    assert.equal(resolveTrustProxySetting('0'), 0);
    assert.equal(resolveTrustProxySetting('loopback'), 'loopback');
  });
});

describe('RT-20261222-01 unit: login failure exponential backoff', () => {
  it('locks after threshold, doubles delay up to cap, recovers and resets on success', () => {
    let current = 1_000_000;
    const limiter = createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 100,
      message: '登录失败次数过多，请稍后再试',
      keyGenerator: accountRateLimitKey,
      backoff: { threshold: 2, baseMs: 30_000, maxMs: 120_000 },
      now: () => current
    });
    const makeReq = () => ({ ip: '198.51.100.10', body: { email: 'Backoff@Test.com' } });

    const invoke = (req) => {
      const res = makeMockResponse();
      let nextCalled = false;
      limiter(req, res, () => { nextCalled = true; });
      return { nextCalled, status: res.statusCode, body: res.body, retryAfter: res.headers['retry-after'] };
    };

    // 第 1 次失败：未锁定
    let req = makeReq();
    assert.equal(invoke(req).nextCalled, true);
    limiter.recordFailure(req);
    assert.equal(limiter.lockStatus(req).locked, false);
    assert.equal(limiter.lockStatus(req).failures, 1);

    // 第 2 次失败：达到阈值，锁定 30s
    current += 1000;
    req = makeReq();
    assert.equal(invoke(req).nextCalled, true);
    limiter.recordFailure(req);
    assert.deepEqual(limiter.lockStatus(req), { locked: true, failures: 2, retryAfter: 30 });
    const locked = invoke(req);
    assert.equal(locked.nextCalled, false);
    assert.equal(locked.status, 429);
    assert.equal(locked.retryAfter, '30');

    // 锁定到期后再次失败：退避翻倍到 60s
    current += 30_001;
    assert.equal(invoke(req).nextCalled, true);
    limiter.recordFailure(req);
    assert.equal(limiter.lockStatus(req).locked, true);
    assert.equal(limiter.lockStatus(req).retryAfter, 60);

    // 下一次失败：120s（达到上限）
    current += 60_001;
    assert.equal(invoke(req).nextCalled, true);
    limiter.recordFailure(req);
    assert.equal(limiter.lockStatus(req).retryAfter, 120);

    // 再失败：指数继续增长但被 maxMs=120s 封顶
    current += 120_001;
    assert.equal(invoke(req).nextCalled, true);
    limiter.recordFailure(req);
    assert.equal(limiter.lockStatus(req).retryAfter, 120);

    // 锁定时间结束后允许再次尝试（恢复）
    current += 120_001;
    assert.equal(invoke(req).nextCalled, true);

    // 成功登录 reset 清零失败计数和锁定
    limiter.reset(req);
    assert.deepEqual(limiter.lockStatus(req), { locked: false, failures: 0, retryAfter: 0 });
    limiter.recordFailure(req);
    assert.equal(limiter.lockStatus(req).failures, 1);
    assert.equal(limiter.lockStatus(req).locked, false);
  });
});

describe('RT-20261222-01 integration: real IP + account lockout', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-rt01-'));
    const catsFile = path.join(tempDir, 'cats.json');
    const usersFile = path.join(tempDir, 'users.json');
    fs.writeFileSync(catsFile, '[]');

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: [],
      trustProxy: 1
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function registerAccount(username, realIp = '198.51.100.2') {
    const res = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: { 'x-forwarded-for': realIp },
      body: {
        username,
        displayName: username,
        email: `${username}@example.com`,
        password: 'password123'
      }
    });
    assert.equal(res.status, 201);
    return res.body.data;
  }

  function login(body, xff) {
    return requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: xff ? { 'x-forwarded-for': xff } : {},
      body
    });
  }

  it('accumulates same-account failures across different real IPs and returns 429 + Retry-After', async () => {
    await registerAccount('rtvictim');
    let last;
    for (let i = 0; i < 11; i += 1) {
      // 每次模拟不同 Cloudflare 边缘/真实客户端 IP，且左侧塞入伪造 XFF 值
      last = await login(
        { email: 'rtvictim@example.com', password: 'wrong-password' },
        `10.0.0.${i + 1}, 203.0.113.${i + 1}`
      );
      if (i < 5) assert.equal(last.status, 401);
    }
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers['retry-after']) >= 1);
  });

  it('forged multi-value X-Forwarded-For cannot bypass per-IP lock or multi-IP global lock', async () => {
    await registerAccount('xffvictim');
    // 右侧真实 IP 均为 203.0.113.40，仅左侧伪造值变化：只锁定 (账号, 真实 IP)，不触发全局锁定
    for (let i = 0; i < 5; i += 1) {
      const res = await login(
        { email: 'xffvictim@example.com', password: 'wrong-password' },
        `192.0.2.${i + 1}, 203.0.113.40`
      );
      assert.equal(res.status, 401);
    }
    const pairLocked = await login(
      { email: 'xffvictim@example.com', password: 'password123' },
      '192.0.2.200, 203.0.113.40'
    );
    assert.equal(pairLocked.status, 429);
    assert.ok(Number(pairLocked.headers['retry-after']) >= 1);

    // 换掉右侧真实 IP：该 IP 未被单 IP 锁定，仍可尝试；此第 6 次失败来自第 2 个真实 IP，触发全局锁定
    const otherIpAttempt = await login(
      { email: 'xffvictim@example.com', password: 'wrong-password' },
      '192.0.2.201, 203.0.113.41'
    );
    assert.equal(otherIpAttempt.status, 401);
    // 全局锁定后，即使换第三个真实 IP 也返回 429
    const blocked = await login(
      { email: 'xffvictim@example.com', password: 'wrong-password' },
      `192.0.2.202, 203.0.113.42`
    );
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);

    // 另一个账号不受影响（不误伤）
    await registerAccount('xffother');
    const other = await login(
      { username: 'xffother', password: 'wrong-password' },
      `203.0.113.40`
    );
    assert.equal(other.status, 401);
  });

  it('single-IP lockout does not block legitimate login from another IP', async () => {
    await registerAccount('wbsingleip', '198.51.100.41');
    for (let i = 0; i < 5; i += 1) {
      const res = await login(
        { email: 'wbsingleip@example.com', password: 'wrong-password' },
        `192.0.2.${i + 1}, 203.0.113.200`
      );
      assert.equal(res.status, 401);
    }
    // 单 IP 攻击者只能锁住自己与账号的组合（即使密码正确也返回 429）
    const sameIp = await login(
      { email: 'wbsingleip@example.com', password: 'password123' },
      '203.0.113.200'
    );
    assert.equal(sameIp.status, 429);
    assert.ok(Number(sameIp.headers['retry-after']) >= 1);

    // 其他 IP 的合法用户不受影响，正确密码可正常登录
    const legitimate = await login(
      { email: 'wbsingleip@example.com', password: 'password123' },
      '203.0.113.201'
    );
    assert.equal(legitimate.status, 200);
  });

  it('triggers account-wide lock only when failures come from multiple source IPs', async () => {
    await registerAccount('wbmultiip', '198.51.100.42');
    for (let i = 0; i < 3; i += 1) {
      const res = await login(
        { email: 'wbmultiip@example.com', password: 'wrong-password' },
        '203.0.113.210'
      );
      assert.equal(res.status, 401);
    }
    // 第 2 个来源 IP 的首次失败：总数 4 未达阈值，仍为 401
    const firstOtherIp = await login(
      { email: 'wbmultiip@example.com', password: 'wrong-password' },
      '203.0.113.211'
    );
    assert.equal(firstOtherIp.status, 401);
    // 第 2 个来源 IP 的第 2 次失败：总数 5 且 ≥2 个来源 IP，触发全局锁定
    const secondOtherIp = await login(
      { email: 'wbmultiip@example.com', password: 'wrong-password' },
      '203.0.113.211'
    );
    assert.equal(secondOtherIp.status, 401);
    const globallyBlocked = await login(
      { email: 'wbmultiip@example.com', password: 'password123' },
      '203.0.113.212'
    );
    assert.equal(globallyBlocked.status, 429);
    assert.ok(Number(globallyBlocked.headers['retry-after']) >= 1);
  });

  it('keeps trust-proxy rightmost address for IP bucket: forged left XFF shares one bucket', async () => {
    // 使用独立的右侧真实 IP（203.0.113.50）打满注册限流桶（10 次/小时）
    for (let i = 0; i < 10; i += 1) {
      const res = await requestJson(baseUrl, '/api/auth/register', {
        method: 'POST',
        headers: { 'x-forwarded-for': `192.0.2.${i + 1}, 203.0.113.50` },
        body: {}
      });
      assert.equal(res.status, 400);
    }
    const blocked = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.18.0.99, 203.0.113.50' },
      body: {}
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);

    // 不同右侧真实 IP 不共用桶，不受伪造左侧值影响
    const otherIp = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: { 'x-forwarded-for': '192.0.2.1, 203.0.113.51' },
      body: {}
    });
    assert.equal(otherIp.status, 400);
  });

  it('resets account failure count after successful login and keeps uniform 401 responses', async () => {
    await registerAccount('rtreset');
    for (let i = 0; i < 4; i += 1) {
      const res = await login(
        { email: 'rtreset@example.com', password: 'wrong-password' },
        `203.0.113.${60 + i}`
      );
      assert.equal(res.status, 401);
    }
    const success = await login(
      { email: 'rtreset@example.com', password: 'password123' },
      '203.0.113.70'
    );
    assert.equal(success.status, 200);

    // 成功登录后失败计数已清零：两次错误仍应返回 401（若未重置，第 6 次已触发锁定）
    const wrongA = await login(
      { email: 'rtreset@example.com', password: 'wrong-password' },
      '203.0.113.71'
    );
    const wrongB = await login(
      { email: 'rtreset@example.com', password: 'wrong-password' },
      '203.0.113.72'
    );
    assert.equal(wrongA.status, 401);
    assert.equal(wrongB.status, 401);

    const unknown = await login(
      { email: 'does-not-exist@example.com', password: 'wrong-password' },
      '203.0.113.73'
    );
    assert.equal(unknown.status, wrongA.status);
    assert.deepEqual(unknown.body, wrongA.body);
  });

  it('shares one canonical account bucket when switching between email and username', async () => {
    await registerAccount('rr3emailbucket', '198.51.100.31');
    for (let i = 0; i < 5; i += 1) {
      const res = await login(
        { email: 'rr3emailbucket@example.com', password: 'wrong-password' },
        `203.0.113.${100 + i}`
      );
      assert.equal(res.status, 401);
    }
    const blockedByUsername = await login(
      { username: 'rr3emailbucket', password: 'wrong-password' },
      '203.0.113.110'
    );
    assert.equal(blockedByUsername.status, 429);
    assert.ok(Number(blockedByUsername.headers['retry-after']) >= 1);

    // 反向：username 触发锁定后，改用 email 同样立即 429
    await registerAccount('rr3usernamebucket', '198.51.100.32');
    for (let i = 0; i < 5; i += 1) {
      const res = await login(
        { username: 'rr3usernamebucket', password: 'wrong-password' },
        `203.0.113.${120 + i}`
      );
      assert.equal(res.status, 401);
    }
    const blockedByEmail = await login(
      { email: 'rr3usernamebucket@example.com', password: 'wrong-password' },
      '203.0.113.130'
    );
    assert.equal(blockedByEmail.status, 429);
    assert.ok(Number(blockedByEmail.headers['retry-after']) >= 1);
  });

  it('clears the shared failure count across identifiers after a successful login', async () => {
    await registerAccount('rr3resetcross', '198.51.100.33');
    for (let i = 0; i < 4; i += 1) {
      const res = await login(
        { email: 'rr3resetcross@example.com', password: 'wrong-password' },
        `203.0.113.${140 + i}`
      );
      assert.equal(res.status, 401);
    }
    const success = await login(
      { username: 'rr3resetcross', password: 'password123' },
      '203.0.113.150'
    );
    assert.equal(success.status, 200);

    for (let i = 0; i < 4; i += 1) {
      const res = await login(
        { username: 'rr3resetcross', password: 'wrong-password' },
        `203.0.113.${151 + i}`
      );
      assert.equal(res.status, 401);
    }
    // 第 5 次失败（改用 email）仍是 401 并触发锁定；第 6 次换回 username 应立即 429
    const fifth = await login(
      { email: 'rr3resetcross@example.com', password: 'wrong-password' },
      '203.0.113.160'
    );
    assert.equal(fifth.status, 401);
    const locked = await login(
      { username: 'rr3resetcross', password: 'wrong-password' },
      '203.0.113.161'
    );
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers['retry-after']) >= 1);
  });

  it('keeps unknown-account buckets isolated from existing accounts', async () => {
    await registerAccount('rr3knowniso', '198.51.100.34');
    for (let i = 0; i < 5; i += 1) {
      const res = await login(
        { email: 'rr3-missing@example.com', password: 'wrong-password' },
        `203.0.113.${170 + i}`
      );
      assert.equal(res.status, 401);
    }
    const unknownLocked = await login(
      { email: 'rr3-missing@example.com', password: 'wrong-password' },
      '203.0.113.180'
    );
    assert.equal(unknownLocked.status, 429);
    assert.ok(Number(unknownLocked.headers['retry-after']) >= 1);

    const known = await login(
      { email: 'rr3knowniso@example.com', password: 'wrong-password' },
      '203.0.113.181'
    );
    assert.equal(known.status, 401);
  });
});

describe('RT-20261222-01 integration: short lockout recovery', () => {
  let tempDir;
  let server;
  let baseUrl;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-rt01-recovery-'));
    const catsFile = path.join(tempDir, 'cats.json');
    const usersFile = path.join(tempDir, 'users.json');
    fs.writeFileSync(catsFile, '[]');

    const limiters = {
      register: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 }),
      loginIp: createRateLimiter({ windowMs: 15 * 60 * 1000, max: 100 }),
      loginAccount: createRateLimiter({
        windowMs: 60 * 1000,
        max: 100,
        message: '登录失败次数过多，请稍后再试',
        keyGenerator: accountRateLimitKey,
        backoff: { threshold: 2, baseMs: 60, maxMs: 120 }
      }),
      stats: createRateLimiter({ windowMs: 60 * 1000, max: 120 }),
      upload: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 30 })
    };

    const app = createApp({
      dataFile: catsFile,
      usersFile,
      staticDir: tempDir,
      uploadDir: path.join(tempDir, 'uploads'),
      seedData: [],
      limiters
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('locks after threshold, recovers after delay, and clears failures on success', async () => {
    const registered = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        username: 'recoveruser',
        displayName: 'recover',
        email: 'recover@example.com',
        password: 'password123'
      }
    });
    assert.equal(registered.status, 201);

    const login = (password) => requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'recover@example.com', password }
    });

    assert.equal((await login('bad-1')).status, 401);
    assert.equal((await login('bad-2')).status, 401);
    const locked = await login('bad-3');
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers['retry-after']) >= 1);

    await new Promise((resolve) => setTimeout(resolve, 90));

    const recovered = await login('password123');
    assert.equal(recovered.status, 200);

    const afterReset = await login('bad-after-reset');
    assert.equal(afterReset.status, 401);
  });
});
