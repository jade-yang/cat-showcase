const express = require('express');
const { accountKeyFor } = require('../middleware/rateLimit');

// 管理页门禁 Cookie：仅管理员登录后下发，只作用于 /admin 页面，不参与 API 认证
const ADMIN_PAGE_COOKIE = 'admin_page';

function setAdminPageCookie(req, res, token, maxAgeMs) {
  res.cookie(ADMIN_PAGE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(req.secure) || process.env.ENABLE_HSTS === '1',
    path: '/admin',
    maxAge: maxAgeMs
  });
}

/**
 * @param {object} options
 * @param {Function} [options.registerLimiter] 注册限流（按 IP）
 * @param {Function} [options.loginIpLimiter] 登录限流（按 IP）
 * @param {Function} [options.loginAccountLimiter] 登录限流（按账号，成功登录后清零）
 */
function createAuthRouter(userService, auth, options = {}) {
  const router = express.Router();
  const { registerLimiter, loginIpLimiter, loginAccountLimiter } = options;
  const passThrough = (req, res, next) => next();

  router.post('/register', registerLimiter || passThrough, (req, res) => {
    const { username, displayName, email, password } = req.body || {};

    if (typeof username !== 'string' || !username.trim()) {
      res.status(400).json({ success: false, message: '用户名不能为空' });
      return;
    }
    if (username.trim().length > 32) {
      res.status(400).json({ success: false, message: '用户名不能超过 32 个字符' });
      return;
    }
    if (displayName !== undefined && (typeof displayName !== 'string' || displayName.trim().length > 40)) {
      res.status(400).json({ success: false, message: '昵称不能超过 40 个字符' });
      return;
    }
    if (typeof email !== 'string' || !email.trim()) {
      res.status(400).json({ success: false, message: '邮箱不能为空' });
      return;
    }
    if (email.trim().length > 254) {
      res.status(400).json({ success: false, message: '邮箱格式不正确' });
      return;
    }
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(email.trim())) {
      res.status(400).json({ success: false, message: '邮箱格式不正确' });
      return;
    }
    if (typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ success: false, message: '密码至少需要6位' });
      return;
    }
    if (password.length > 128) {
      res.status(400).json({ success: false, message: '密码不能超过128位' });
      return;
    }

    try {
      const result = userService.register({ username, displayName, email, password });
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      if (error.status) {
        res.status(error.status).json({ success: false, message: error.message });
      } else {
        console.error(error);
        res.status(500).json({ success: false, message: '注册失败' });
      }
    }
  });

  // 在账号限流中间件之前解析规范账号，确保固定窗口、recordFailure、reset 共用同一 key；
  // 锁定检查仍先于密码校验，响应不区分账号是否存在。
  const resolveLoginAccountKey = (req, res, next) => {
    const body = req.body || {};
    const candidate = body.email || body.username || '';
    const resolved = userService.resolveLoginAccount({ email: candidate });
    req.loginAccountKey = accountKeyFor({
      userId: resolved.user ? resolved.user.id : undefined,
      credential: resolved.credential
    });
    next();
  };

  router.post(
    '/login',
    loginIpLimiter || passThrough,
    loginAccountLimiter ? resolveLoginAccountKey : passThrough,
    loginAccountLimiter || passThrough,
    (req, res) => {
      const { email, username, password } = req.body || {};

      const credential = typeof (email || username) === 'string' ? (email || username).trim() : '';
      if (!credential) {
        res.status(400).json({ success: false, message: '请提供邮箱或用户名' });
        return;
      }
      if (credential.length > 254) {
        res.status(400).json({ success: false, message: '邮箱或用户名过长' });
        return;
      }
      if (typeof password !== 'string' || !password) {
        res.status(400).json({ success: false, message: '密码不能为空' });
        return;
      }
      if (password.length > 128) {
        res.status(400).json({ success: false, message: '密码不能超过128位' });
        return;
      }

      try {
        const result = userService.login({ email: credential, username: credential, password });
        // 登录成功清零该账号的失败计数，避免正常用户被之前的输错密码误伤
        if (loginAccountLimiter && loginAccountLimiter.reset) {
          loginAccountLimiter.reset(req);
        }
        if (result.user && result.user.role === 'admin') {
          setAdminPageCookie(req, res, result.token, userService.tokenTtlMs);
        }
        res.json({ success: true, data: result });
      } catch (error) {
        if (error.status === 401 && loginAccountLimiter && loginAccountLimiter.recordFailure) {
          // 仅对凭据错误计入账号维度退避；账号不存在与密码错误响应一致，不泄露账号是否存在
          loginAccountLimiter.recordFailure(req);
        }
        if (error.status) {
          res.status(error.status).json({ success: false, message: error.message });
        } else {
          console.error(error);
          res.status(500).json({ success: false, message: '登录失败' });
        }
      }
    }
  );

  router.get('/me', auth.required, (req, res) => {
    res.json({ success: true, data: { user: userService.sanitizeUser(req.user) } });
  });

  router.post('/logout', auth.required, (req, res) => {
    userService.removeToken(req.token);
    res.clearCookie(ADMIN_PAGE_COOKIE, { path: '/admin' });
    res.json({ success: true, message: '已退出登录' });
  });

  return router;
}

module.exports = createAuthRouter;
