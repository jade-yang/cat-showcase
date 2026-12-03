/**
 * 统一安全响应头（等价于 helmet 的核心子集，避免额外依赖）。
 * 说明：
 * - script-src 不允许 'unsafe-inline'，前端不允许再使用内联事件处理器；
 * - style-src 保留 'unsafe-inline'，因为页面大量使用内联 style 属性与动态样式；
 * - img-src 允许 https:，猫咪图片支持外链与 data:image。
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

function securityHeaders() {
  return function applySecurityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    // 仅在 HTTPS（或显式开启）时下发 HSTS，避免本地 HTTP 开发被浏览器强制升级
    if (req.secure || process.env.ENABLE_HSTS === '1') {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  };
}

module.exports = { securityHeaders, CSP };
