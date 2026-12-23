const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createRateLimiter, accountRateLimitKey } = require('../middleware/rateLimit');

function makeResponse() {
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

function makeReq(ip, email = 'victim@example.com') {
  return { ip, body: { email } };
}

describe('WB-04: account + source IP lockout design', () => {
  function setup(nowRef) {
    return createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 100,
      message: '登录失败次数过多，请稍后再试',
      keyGenerator: accountRateLimitKey,
      backoff: { threshold: 3, baseMs: 30_000, maxMs: 120_000 },
      now: () => nowRef.current
    });
  }

  function invoke(limiter, req) {
    const res = makeResponse();
    let nextCalled = false;
    limiter(req, res, () => { nextCalled = true; });
    return { nextCalled, status: res.statusCode, retryAfter: res.headers['retry-after'] };
  }

  it('locks only the attacking IP pair and leaves other IPs usable', () => {
    const nowRef = { current: 1_000_000 };
    const limiter = setup(nowRef);
    const attacker = makeReq('203.0.113.10');
    for (let i = 0; i < 3; i += 1) {
      assert.equal(invoke(limiter, attacker).nextCalled, true);
      limiter.recordFailure(attacker);
    }
    const blocked = invoke(limiter, attacker);
    assert.equal(blocked.nextCalled, false);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAfter, '30');

    const legitimate = makeReq('203.0.113.11');
    assert.equal(invoke(limiter, legitimate).nextCalled, true);
    assert.deepEqual(limiter.lockStatus(legitimate), { locked: false, failures: 0, retryAfter: 0 });
    assert.equal(limiter.lockStatus(attacker).locked, true);
  });

  it('escalates to an account-wide lock once failures span multiple IPs', () => {
    const nowRef = { current: 2_000_000 };
    const limiter = setup(nowRef);
    const ipA = makeReq('203.0.113.20');
    const ipB = makeReq('203.0.113.21');
    const ipC = makeReq('203.0.113.22');

    // 同一 IP 失败 2 次，未达阈值
    for (let i = 0; i < 2; i += 1) {
      invoke(limiter, ipA);
      limiter.recordFailure(ipA);
    }
    assert.equal(invoke(limiter, ipB).nextCalled, true);
    limiter.recordFailure(ipB); // 总数 3、来源 IP 2 个 -> 全局锁定
    assert.equal(limiter.lockStatus(ipC).locked, true);
    const globallyBlocked = invoke(limiter, ipC);
    assert.equal(globallyBlocked.status, 429);
    assert.equal(globallyBlocked.retryAfter, '30');

    // 退避翻倍：锁定到期后再次失败 -> 60s
    nowRef.current += 30_001;
    assert.equal(invoke(limiter, ipC).nextCalled, true);
    limiter.recordFailure(ipC);
    assert.equal(limiter.lockStatus(ipA).retryAfter, 60);

    // 合法用户成功登录后 reset 清零
    limiter.reset(ipC);
    assert.deepEqual(limiter.lockStatus(ipA), { locked: false, failures: 0, retryAfter: 0 });
  });
});
