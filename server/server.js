const path = require('node:path');
const cors = require('cors');
const express = require('express');

// 加载环境变量（优先 .env.local，其次 .env）
try { require('dotenv').config({ path: [path.resolve(__dirname, '..', '.env.local'), path.resolve(__dirname, '..', '.env')] }); } catch (e) {}

const createCatsRouter = require('./routes/cats');
const createUploadRouter = require('./routes/upload');
const createAuthRouter = require('./routes/auth');
const createCommentsRouter = require('./routes/comments');
const createAdminRouter = require('./routes/admin');
const { CatService, HttpError } = require('./services/catService');
const { UserService } = require('./services/userService');
const { CommentService } = require('./services/commentService');
const { createAuthMiddleware } = require('./middleware/auth');
const { createRateLimiter, accountRateLimitKey } = require('./middleware/rateLimit');
const { securityHeaders } = require('./middleware/securityHeaders');
const { paginateList } = require('./utils/pagination');
const { toPublicCats } = require('./utils/catSerializer');

const projectRoot = path.resolve(__dirname, '..');
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const uploadsRoot = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, 'uploads');
const defaultDataFile = path.join(dataDir, 'cats.json');
const defaultUsersFile = path.join(dataDir, 'users.json');
const defaultCommentsFile = path.join(dataDir, 'comments.json');
const defaultUploadDir = uploadsRoot;

// 静态服务白名单：只有这些根级前端文件允许公开访问。
// 不再把整个仓库根交给 express.static，避免 server/data、密钥、内部配置被读取。
const ALLOWED_STATIC_FILES = new Set([
  'index.html',
  'styles.css',
  'admin.css',
  'script.js',
  'admin.js',
  'api.js',
  'auth.js',
  'comments.js',
  'growth.js',
  'play.js',
  'poster.js'
]);

// 显式拒绝的路径（即使以后有人改动白名单，这些也永远不对外提供）
const BLOCKED_PATH_PATTERNS = [
  /^\/server(\/|$)/,
  /^\/\.git(\/|$)/,
  /^\/\.claude(\/|$)/,
  /^\/\.codegraph(\/|$)/,
  /^\/\.cursor(\/|$)/,
  /^\/\.idea(\/|$)/,
  /^\/\.workbuddy(\/|$)/,
  /^\/node_modules(\/|$)/,
  /^\/coverage(\/|$)/
];

// 解析 TRUST_PROXY：仅在应用确实只接受可信反向代理（OpenResty/Nginx）访问时开启。
// 生产推荐 TRUST_PROXY=1：只信任最近一跳代理写入的 X-Forwarded-For 最右值，
// 攻击者伪造的左侧多值 XFF 不会改变 req.ip / 限流桶。
function resolveTrustProxySetting(rawValue) {
  if (rawValue === undefined || rawValue === null) return undefined;
  const raw = String(rawValue).trim();
  if (!raw) return undefined;
  if (raw === 'true') return 1;
  if (raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

// 读取指定 Cookie（仅用于 /admin 页面门禁）
function readCookie(header, name) {
  if (!header) return '';
  const pairs = header.split(';');
  for (const pair of pairs) {
    const index = pair.indexOf('=');
    if (index === -1) continue;
    if (pair.slice(0, index).trim() === name) {
      const value = pair.slice(index + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch (error) {
        return value;
      }
    }
  }
  return '';
}

// 框架层（body-parser / multer）原始错误不直接回显，避免泄露解析器细节
const FRAMEWORK_ERROR_TYPES = new Set([
  'entity.parse.failed',
  'entity.too.large',
  'encoding.unsupported',
  'charset.unsupported',
  'request.aborted',
  'request.size.invalid',
  'parameters.too.many'
]);
const CLIENT_ERROR_MESSAGES = {
  400: '请求参数不正确',
  401: '未认证或登录已过期',
  403: '没有权限',
  404: '资源不存在',
  405: '请求方法不允许',
  409: '请求冲突，请稍后重试',
  413: '请求体过大',
  415: '不支持的请求类型',
  429: '请求过于频繁'
};

const FILE_ERROR_CODES = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'EISDIR',
  'ENOTDIR',
  'EMFILE',
  'ENFILE',
  'ELOOP',
  'ENAMETOOLONG',
  'EROFS'
]);

function isFileSystemError(error) {
  return Boolean(error) && (
    (typeof error.code === 'string' && FILE_ERROR_CODES.has(error.code)) ||
    typeof error.syscall === 'string'
  );
}

function isRawFrameworkError(error) {
  return Boolean(error) && (
    error.name === 'MulterError' ||
    error.name === 'SyntaxError' ||
    typeof error.expose === 'boolean' ||
    (typeof error.type === 'string' && FRAMEWORK_ERROR_TYPES.has(error.type))
  );
}

function createApp(options = {}) {
  const app = express();
  const dataFile = options.dataFile || defaultDataFile;
  const uploadDir = options.uploadDir || defaultUploadDir;
  const staticDir = options.staticDir || projectRoot;
  const usersFile = options.usersFile || defaultUsersFile;
  const interactionsFile = options.interactionsFile || path.join(path.dirname(dataFile), 'interactions.json');
  const catService = new CatService({ dataFile, seedData: options.seedData || [], interactionsFile });
  const userService = new UserService({ dataFile: usersFile, tokenTtlMs: options.tokenTtlMs });
  const commentService = new CommentService({ dataFile: options.commentsFile || defaultCommentsFile });
  const bypassAuth = options.bypassAuth || false;
  const auth = createAuthMiddleware(userService, bypassAuth);

  // 登录/注册/互动写入口限流（进程内固定窗口，单实例部署可用）
  const limiters = options.limiters || {
    register: createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, message: '注册过于频繁，请稍后再试' }),
    loginIp: createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, message: '登录尝试过于频繁，请稍后再试' }),
    loginAccount: createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 10,
      message: '登录失败次数过多，请稍后再试',
      keyGenerator: accountRateLimitKey,
      // 连续失败 5 次后指数退避：30s → 60s → 120s … 上限 15 分钟；成功登录清零
      backoff: { threshold: 5, baseMs: 30 * 1000, maxMs: 15 * 60 * 1000 }
    }),
    stats: createRateLimiter({ windowMs: 60 * 1000, max: 120, message: '操作过于频繁，请稍后再试' }),
    upload: createRateLimiter({
      windowMs: 60 * 60 * 1000,
      max: 30,
      message: '上传过于频繁，请稍后再试',
      keyGenerator: (req) => (req.user && req.user.id) || req.ip || 'unknown'
    }),
    comments: createRateLimiter({
      windowMs: 60 * 1000,
      max: 10,
      message: '评论过于频繁，请稍后再试',
      keyGenerator: (req) => (req.user && req.user.id) || req.ip || 'unknown'
    })
  };

  // 部署在可信反向代理（OpenResty/Nginx）之后时设置 TRUST_PROXY=1，
  // 且代理必须用真实客户端地址覆盖 X-Forwarded-For；应用端口不应绕过代理直接暴露。
  const trustProxy = options.trustProxy !== undefined
    ? options.trustProxy
    : resolveTrustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) {
    app.set('trust proxy', trustProxy);
  }

  app.locals.catService = catService;

  // 确保管理员账号存在
  userService.ensureAdminUser();

  app.disable('x-powered-by');
  app.use(securityHeaders());

  // CORS 白名单：默认只允许同源；跨域部署通过 CORS_ORIGINS 显式配置
  const corsOrigins = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.use(cors({
    origin(origin, callback) {
      if (!origin || corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: false
  }));
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  app.use('/api/auth', createAuthRouter(userService, auth, {
    registerLimiter: limiters.register,
    loginIpLimiter: limiters.loginIp,
    loginAccountLimiter: limiters.loginAccount
  }));
  app.use('/api/cats', createCatsRouter(catService, auth, { statsLimiter: limiters.stats }));
  app.use('/api/upload', createUploadRouter(uploadDir, auth, { uploadLimiter: limiters.upload }));
  app.use('/api/admin', createAdminRouter(catService, commentService, userService, auth));
  app.use('/api', createCommentsRouter(commentService, auth, { catService, commentLimiter: limiters.comments }));
  app.use('/uploads', express.static(uploadDir, {
    fallthrough: false,
    dotfiles: 'deny',
    index: false,
    immutable: true,
    maxAge: '7d',
    setHeaders(res) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
    }
  }));

  // 健康检查：容器 healthcheck 与负载均衡探活使用
  app.get('/api/health', (req, res) => {
    res.json({ success: true, status: 'ok' });
  });

  // 仅按白名单提供根级静态文件；其余路径一律放行给后续路由/404 处理
  const staticHandler = express.static(staticDir, { index: false, dotfiles: 'deny' });
  app.use((req, res, next) => {
    if (BLOCKED_PATH_PATTERNS.some((pattern) => pattern.test(req.path))) {
      res.status(404).json({ success: false, message: '资源不存在' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const requestedName = req.path.startsWith('/') ? req.path.slice(1) : req.path;
    if (!ALLOWED_STATIC_FILES.has(requestedName)) {
      next();
      return;
    }
    staticHandler(req, res, next);
  });

  // 管理页门禁：只向持有管理员登录 Cookie 的请求返回页面
  app.get('/admin', (req, res) => {
    const token = readCookie(req.headers.cookie, 'admin_page');
    const user = token ? userService.getUserByToken(token) : null;
    if (!user || user.role !== 'admin') {
      res.redirect(302, '/');
      return;
    }
    // Express 5：使用 root 选项，避免绝对路径中的隐藏目录被 sendFile 拒绝
    res.sendFile('admin.html', { root: staticDir });
  });

  app.get('/admin.html', (req, res) => {
    res.redirect('/admin');
  });
  app.get('/api/users/me/cats', auth.required, (req, res) => {
    const cats = catService.list().filter(c => c.uploaderId === req.user.id);
    const page = paginateList(cats, req.query);
    res.json({ success: true, data: toPublicCats(page.items, req.user), pagination: page.pagination });
  });

  // 首页仅对根路径提供；未知路径交给统一 404，避免把任意路径都回成首页
  app.get('/', (req, res) => {
    res.sendFile('index.html', { root: staticDir });
  });

  app.use((req, res) => {
    res.status(404).json({ success: false, message: '资源不存在' });
  });

  app.use((error, req, res, next) => {
    const status = Number(error.status) || Number(error.statusCode) || 500;
    let message;
    if (status >= 500) {
      console.error(error);
      message = '服务器错误';
    } else if (typeof error.userMessage === 'string') {
      message = error.userMessage;
    } else if (isRawFrameworkError(error) || isFileSystemError(error)) {
      // 静态文件/发送文件错误（如 ENOENT）与框架错误不回显原始 message，
      // 避免泄露服务器绝对路径或内部细节。
      message = CLIENT_ERROR_MESSAGES[status] || '请求无效';
    } else {
      message = error.message || CLIENT_ERROR_MESSAGES[status] || '请求无效';
    }
    res.status(status).json({ success: false, message });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, (error) => {
    // Express 5：监听失败（如 EADDRINUSE）会作为参数传给回调，而非直接抛出
    if (error) throw error;
    console.log(`Cat showcase server running at http://localhost:${port}`);
  });
}

module.exports = { createApp, resolveTrustProxySetting };
