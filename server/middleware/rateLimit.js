const crypto = require('node:crypto');

/**
 * 登录账号维度限流 key：
 * - 已存在账号：使用 user.id 的不可逆摘要（acct:user: 前缀），同一账号无论用邮箱还是用户名登录都命中同一桶；
 * - 未知账号：使用规范化凭据的不可逆摘要（acct:unknown: 前缀），与已存在账号 key 空间隔离。
 * key 中不包含明文邮箱/用户名，也不包含 req.ip，保证同一账号在跨 Cloudflare 边缘/跨 IP 时落在同一桶内。
 */
function accountKeyFor({ userId, credential } = {}) {
  if (typeof userId === 'string' && userId) {
    const digest = crypto.createHash('sha256').update(`login-account:user:v1:${userId}`).digest('hex');
    return `acct:user:${digest}`;
  }
  const normalized = typeof credential === 'string' ? credential.trim().toLowerCase() : '';
  const digest = crypto.createHash('sha256').update(`login-account:unknown:v1:${normalized}`).digest('hex');
  return `acct:unknown:${digest}`;
}

function accountRateLimitKey(req) {
  if (req && typeof req.loginAccountKey === 'string' && req.loginAccountKey) {
    return req.loginAccountKey;
  }
  const body = (req && req.body) || {};
  const candidate = body.email || body.username || '';
  return accountKeyFor({ credential: candidate });
}

/**
 * 轻量级固定窗口限流器（进程内，无外部依赖）。
 * 适用于单实例部署；多实例部署需改用 Redis 等共享存储。
 *
 * 可选 backoff 配置用于登录失败退避/锁定：
 * - recordFailure(req) 记录一次凭据失败；连续失败达到 threshold 后按指数退避锁定，
 *   每次再次失败锁定时间翻倍，最长不超过 maxMs；
 * - 失败计数在 windowMs 内未再失败会自动过期，reset(req)/resetKey 会清零计数与锁定；
 * - 锁定期间直接返回 429 + Retry-After。
 */
function createRateLimiter({
  windowMs,
  max,
  keyGenerator,
  message = '请求过于频繁，请稍后再试',
  backoff,
  now = Date.now
}) {
  if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(max) || max <= 0) {
    throw new Error('createRateLimiter: windowMs 与 max 必须是正数');
  }
  if (typeof now !== 'function') {
    throw new Error('createRateLimiter: now 必须是函数');
  }
  const backoffConfig = backoff
    ? {
        threshold: Number(backoff.threshold),
        baseMs: Number(backoff.baseMs),
        maxMs: Number(backoff.maxMs)
      }
    : null;
  if (backoffConfig) {
    if (!Number.isFinite(backoffConfig.threshold) || backoffConfig.threshold <= 0 ||
        !Number.isFinite(backoffConfig.baseMs) || backoffConfig.baseMs <= 0 ||
        !Number.isFinite(backoffConfig.maxMs) || backoffConfig.maxMs < backoffConfig.baseMs) {
      throw new Error('createRateLimiter: backoff.threshold/baseMs/maxMs 配置无效');
    }
  }

  const buckets = new Map();
  const failureBuckets = new Map();
  const resolveKey = (req) => (keyGenerator ? keyGenerator(req) : (req.ip || 'unknown'));

  function sendTooMany(res, retryAfterMs) {
    const retryAfter = Math.max(1, Math.ceil(retryAfterMs / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({ success: false, message });
  }

  function rateLimiter(req, res, next) {
    const current = now();
    const key = resolveKey(req);

    if (backoffConfig) {
      const failure = failureBuckets.get(key);
      if (failure && failure.lockUntil > current) {
        sendTooMany(res, failure.lockUntil - current);
        return;
      }
    }

    const bucket = buckets.get(key);

    if (!bucket || current >= bucket.resetAt) {
      // 机会性清理，避免 Map 无界增长（小内存部署，阈值压低到 1000）
      if (buckets.size > 1000) {
        for (const [bucketKey, value] of buckets) {
          if (current >= value.resetAt) buckets.delete(bucketKey);
        }
      }
      buckets.set(key, { count: 1, resetAt: current + windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      sendTooMany(res, bucket.resetAt - current);
      return;
    }

    next();
  }

  // 仅在凭据校验失败（401）时调用；未知账号与已知账号走同一路径，不泄露账号是否存在
  rateLimiter.recordFailure = (req) => {
    if (!backoffConfig) return;
    const current = now();
    const key = resolveKey(req);
    let failure = failureBuckets.get(key);
    if (!failure || (current >= failure.expiresAt && failure.lockUntil <= current)) {
      failure = { count: 0, expiresAt: current + windowMs, lockUntil: 0 };
    }
    failure.count += 1;
    failure.expiresAt = current + windowMs;
    if (failure.count >= backoffConfig.threshold) {
      const exponent = failure.count - backoffConfig.threshold;
      const delay = Math.min(backoffConfig.baseMs * (2 ** exponent), backoffConfig.maxMs);
      failure.lockUntil = current + delay;
    }
    failureBuckets.set(key, failure);
    if (failureBuckets.size > 1000) {
      for (const [failureKey, value] of failureBuckets) {
        if (current >= value.expiresAt && value.lockUntil <= current) failureBuckets.delete(failureKey);
      }
    }
  };

  rateLimiter.lockStatus = (req) => {
    if (!backoffConfig) return { locked: false, failures: 0, retryAfter: 0 };
    const current = now();
    const failure = failureBuckets.get(resolveKey(req));
    if (!failure) {
      return { locked: false, failures: 0, retryAfter: 0 };
    }
    if (failure.lockUntil > current) {
      return {
        locked: true,
        failures: failure.count,
        retryAfter: Math.ceil((failure.lockUntil - current) / 1000)
      };
    }
    if (current >= failure.expiresAt) {
      return { locked: false, failures: 0, retryAfter: 0 };
    }
    return { locked: false, failures: failure.count, retryAfter: 0 };
  };

  // 登录成功等场景可主动清零，避免正常用户被之前的失败计数误伤
  rateLimiter.reset = (req) => {
    const key = resolveKey(req);
    buckets.delete(key);
    failureBuckets.delete(key);
  };
  rateLimiter.resetKey = (key) => {
    buckets.delete(key);
    failureBuckets.delete(key);
  };
  rateLimiter.keyFor = resolveKey;

  return rateLimiter;
}

module.exports = { createRateLimiter, accountRateLimitKey, accountKeyFor };
