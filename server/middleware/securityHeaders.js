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
    // 仅在 HTTPS 请求（req.secure，需正确配置 TRUST_PROXY 且反代传递 X-Forwarded-Proto=https）时下发 HSTS；
    // 宿主机 OpenResty 的两处重复 HSTS add_header 计划在部署阶段移除，应用侧负责输出单条 1 年 HSTS。
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

module.exports = { securityHeaders, CSP };
