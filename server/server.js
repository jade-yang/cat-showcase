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
const { createRateLimiter } = require('./middleware/rateLimit');
const { securityHeaders } = require('./middleware/securityHeaders');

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
  'admin.html',
  'styles.css',
  'admin.css',
  'script.js',
  'admin.js',
  'api.js',
  'auth.js',
  'comments.js',
  'growth.js',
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

function createApp(options = {}) {
  const app = express();
  const dataFile = options.dataFile || defaultDataFile;
  const uploadDir = options.uploadDir || defaultUploadDir;
  const staticDir = options.staticDir || projectRoot;
  const usersFile = options.usersFile || defaultUsersFile;
  const catService = new CatService({ dataFile, seedData: options.seedData || [] });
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
      message: '该账号登录失败次数过多，请 15 分钟后再试',
      keyGenerator: (req) => {
        const body = req.body || {};
        const credential = String(body.email || body.username || '').trim().toLowerCase();
        return `${req.ip || 'unknown'}:${credential}`;
      }
    }),
    stats: createRateLimiter({ windowMs: 60 * 1000, max: 120, message: '操作过于频繁，请稍后再试' }),
    upload: createRateLimiter({
      windowMs: 60 * 60 * 1000,
      max: 30,
      message: '上传过于频繁，请稍后再试',
      keyGenerator: (req) => (req.user && req.user.id) || req.ip || 'unknown'
    })
  };

  // 部署在 Nginx 等反向代理之后时设置 TRUST_PROXY=1，限流才能取到真实客户端 IP
  if (process.env.TRUST_PROXY) {
    const value = process.env.TRUST_PROXY;
    app.set('trust proxy', value === 'true' ? 1 : Number(value) || value);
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
  app.use('/api', createCommentsRouter(commentService, auth));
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

  app.get('/admin', (req, res) => {
    res.sendFile(path.join(staticDir, 'admin.html'));
  });

  app.get('/admin.html', (req, res) => {
    res.redirect('/admin');
  });
  app.get('/api/users/me/cats', auth.required, (req, res) => {
    const cats = catService.list().filter(c => c.uploaderId === req.user.id);
    res.json({ success: true, data: cats });
  });

  // 首页仅对根路径提供；未知路径交给统一 404，避免把任意路径都回成首页
  app.get('/', (req, res) => {
    res.sendFile(path.join(staticDir, 'index.html'));
  });

  app.use((req, res) => {
    res.status(404).json({ success: false, message: '资源不存在' });
  });

  app.use((error, req, res, next) => {
    const status = error.status || 500;
    const message = status >= 500 ? '服务器错误' : error.message;
    if (status >= 500) {
      console.error(error);
    }
    res.status(status).json({ success: false, message });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Cat showcase server running at http://localhost:${port}`);
  });
}

module.exports = { createApp };
