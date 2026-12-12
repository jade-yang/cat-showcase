/**
 * 轻量级固定窗口限流器（进程内，无外部依赖）。
 * 适用于单实例部署；多实例部署需改用 Redis 等共享存储。
 */
function createRateLimiter({ windowMs, max, keyGenerator, message = '请求过于频繁，请稍后再试' }) {
  if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(max) || max <= 0) {
    throw new Error('createRateLimiter: windowMs 与 max 必须是正数');
  }

  const buckets = new Map();
  const resolveKey = (req) => (keyGenerator ? keyGenerator(req) : (req.ip || 'unknown'));

  function rateLimiter(req, res, next) {
    const now = Date.now();
    const key = resolveKey(req);
    const bucket = buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      // 机会性清理，避免 Map 无界增长（小内存部署，阈值压低到 1000）
      if (buckets.size > 1000) {
        for (const [bucketKey, value] of buckets) {
          if (now >= value.resetAt) buckets.delete(bucketKey);
        }
      }
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ success: false, message });
      return;
    }

    next();
  }

  // 登录成功等场景可主动清零，避免正常用户被之前的失败计数误伤
  rateLimiter.reset = (req) => buckets.delete(resolveKey(req));
  rateLimiter.resetKey = (key) => buckets.delete(key);
  rateLimiter.keyFor = resolveKey;

  return rateLimiter;
}

module.exports = { createRateLimiter };
