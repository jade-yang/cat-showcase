const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../utils/fileLock');
const { containsHtmlMarkup } = require('../utils/textSanitizer');

const SALT_LEN = 16;
const KEY_LEN = 64;
const ITERATIONS = 100000;
const DIGEST = 'sha512';

// Token 有效期：默认 7 天，可用 TOKEN_TTL_MS 覆盖（毫秒）
const DEFAULT_TOKEN_TTL_MS = Number(process.env.TOKEN_TTL_MS) > 0
  ? Number(process.env.TOKEN_TTL_MS)
  : 7 * 24 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class UserService {
  constructor({ dataFile, tokenTtlMs }) {
    this.dataFile = dataFile;
    this.tokenTtlMs = Number(tokenTtlMs) > 0 ? Number(tokenTtlMs) : DEFAULT_TOKEN_TTL_MS;
    this.ensureDataFile();
    this.ensureTokensFile();
    this.migrateLegacyTokens();
    this.pruneExpiredTokens();
  }

  ensureDataFile() {
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    if (!fs.existsSync(this.dataFile)) {
      fs.writeFileSync(this.dataFile, '[]', 'utf8');
    }
  }

  readUsers() {
    try {
      const raw = fs.readFileSync(this.dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('not array');
      return parsed;
    } catch (error) {
      throw new HttpError(500, '读取用户数据失败');
    }
  }

  writeUsers(users) {
    const tempFile = `${this.dataFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(users, null, 2), 'utf8');
    fs.renameSync(tempFile, this.dataFile);
  }

  /**
   * 在文件锁内读取用户列表，交给 mutator 修改后原子回写。
   * 供管理路由替换「readUsers → 修改 → writeUsers」的非原子写法。
   */
  transactUsers(mutator) {
    return withFileLock(this.dataFile, () => {
      const users = this.readUsers();
      const result = mutator(users);
      this.writeUsers(users);
      return result;
    });
  }

  hashPassword(password) {
    const salt = crypto.randomBytes(SALT_LEN).toString('hex');
    const hash = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LEN, DIGEST).toString('hex');
    return `${salt}:${hash}`;
  }

  verifyPassword(password, stored) {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const [salt, hash] = stored.split(':');
    if (!salt || !hash) return false;
    try {
      const expected = Buffer.from(hash, 'hex');
      const actual = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LEN, DIGEST);
      if (expected.length !== actual.length) return false;
      return crypto.timingSafeEqual(expected, actual);
    } catch (error) {
      return false;
    }
  }

  generateToken() {
    return crypto.randomBytes(32).toString('hex');
  }

  hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  generateId() {
    return `user-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  }

  register({ username, displayName, email, password }) {
    const newUser = withFileLock(this.dataFile, () => {
      const users = this.readUsers();
      const emailLower = email.toLowerCase().trim();
      const userLower = username.toLowerCase().trim();

      if (containsHtmlMarkup(String(username)) || containsHtmlMarkup(String(displayName || ''))) {
        throw new HttpError(400, '输入包含不允许的 HTML 标记');
      }

      // 邮箱与用户名冲突返回完全一致的文案，避免注册接口泄露具体哪个字段已被占用
      if (
        users.some(u => u.email.toLowerCase() === emailLower) ||
        users.some(u => u.username.toLowerCase() === userLower)
      ) {
        throw new HttpError(400, '该账号已存在，请更换后重试');
      }

      const now = new Date().toISOString();
      const user = {
        id: this.generateId(),
        username: String(username).trim().slice(0, 32),
        displayName: String(displayName || '').trim().slice(0, 40) || String(username).trim().slice(0, 32),
        email: emailLower.slice(0, 254),
        passwordHash: this.hashPassword(password),
        avatar: '',
        role: 'user',
        createdAt: now,
        updatedAt: now
      };

      users.push(user);
      this.writeUsers(users);
      return user;
    });

    const token = this.generateToken();
    this.storeToken(token, newUser.id);
    return { token, user: this.sanitizeUser(newUser) };
  }

  /**
   * 按登录的既有匹配顺序（先邮箱、后用户名）解析规范账号。
   * 供登录路由提前解析账号限流 key，以及 login 复用同一匹配规则。
   */
  resolveLoginAccount({ email, username } = {}) {
    const candidate = email || username || '';
    const credential = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
    if (!credential) {
      return { user: null, credential: '' };
    }
    const users = this.readUsers();
    // 按邮箱查找，未找到则按用户名查找
    let user = users.find(u => u.email.toLowerCase() === credential);
    if (!user) {
      user = users.find(u => u.username.toLowerCase() === credential);
    }
    return { user: user || null, credential };
  }

  login({ email, username, password }) {
    const { user, credential } = this.resolveLoginAccount({ email, username });
    if (!credential) {
      throw new HttpError(400, '请输入邮箱或用户名');
    }
    if (!user) {
      throw new HttpError(401, '邮箱/用户名或密码不正确');
    }
    if (!this.verifyPassword(password, user.passwordHash)) {
      throw new HttpError(401, '邮箱/用户名或密码不正确');
    }

    const token = this.generateToken();
    this.storeToken(token, user.id);
    return { token, user: this.sanitizeUser(user) };
  }

  getUserByToken(token) {
    if (!token) return null;
    const tokenHash = this.hashToken(token);
    const tokens = this.readTokens();
    const index = tokens.findIndex(t => typeof t.tokenHash === 'string' && safeEqual(t.tokenHash, tokenHash));
    if (index === -1) return null;

    const entry = tokens[index];
    if (!entry.expiresAt || Date.parse(entry.expiresAt) <= Date.now()) {
      // 读路径不做写操作：过期清理交给启动时 pruneExpiredTokens 与登录时 storeToken
      return null;
    }

    const users = this.readUsers();
    return users.find(u => u.id === entry.userId) || null;
  }

  getTokenUser(tokenPath) {
    if (!fs.existsSync(tokenPath)) return null;
    try {
      const raw = fs.readFileSync(tokenPath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed;
    } catch (e) {
      return null;
    }
  }

  readTokens() {
    try {
      const raw = fs.readFileSync(this.tokenFile, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * 兼容旧版本明文令牌文件：原地转换为 tokenHash，并补上过期时间。
   * 迁移后 tokens.json 不再保存可直接使用的明文令牌。
   */
  migrateLegacyTokens() {
    withFileLock(this.tokenFile, () => this.migrateLegacyTokensLocked());
  }

  migrateLegacyTokensLocked() {
    const tokens = this.readTokens();
    let changed = false;
    const migrated = tokens.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        changed = true;
        return null;
      }
      const legacyToken = typeof entry.token === 'string' ? entry.token : '';
      const next = { ...entry };
      if (legacyToken) {
        changed = true;
        delete next.token;
        if (!next.tokenHash) {
          const createdAt = Date.parse(entry.createdAt);
          const base = Number.isFinite(createdAt) ? createdAt : Date.now();
          next.tokenHash = this.hashToken(legacyToken);
          next.createdAt = new Date(base).toISOString();
          next.expiresAt = new Date(base + this.tokenTtlMs).toISOString();
        }
      }
      if (!next.tokenHash) {
        changed = true;
        return null;
      }
      return next;
    }).filter(Boolean);

    if (changed) this.writeTokens(migrated);
  }

  pruneExpiredTokens() {
    withFileLock(this.tokenFile, () => this.pruneExpiredTokensLocked());
  }

  pruneExpiredTokensLocked() {
    const tokens = this.readTokens();
    const now = Date.now();
    const valid = tokens.filter((entry) =>
      entry && typeof entry.tokenHash === 'string' &&
      typeof entry.expiresAt === 'string' && Date.parse(entry.expiresAt) > now
    );
    if (valid.length !== tokens.length) this.writeTokens(valid);
  }

  writeTokens(tokens) {
    const tempFile = `${this.tokenFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(tokens, null, 2), 'utf8');
    fs.renameSync(tempFile, this.tokenFile);
  }

  storeToken(token, userId) {
    withFileLock(this.tokenFile, () => {
      const tokens = this.readTokens();
      const now = Date.now();
      // 同一用户只保留一个会话，并顺手清掉已过期记录，避免文件无限增长
      const filtered = tokens.filter(t =>
        t.userId !== userId &&
        typeof t.expiresAt === 'string' && Date.parse(t.expiresAt) > now
      );
      filtered.push({
        tokenHash: this.hashToken(token),
        userId,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + this.tokenTtlMs).toISOString()
      });
      this.writeTokens(filtered);
    });
  }

  removeToken(token) {
    withFileLock(this.tokenFile, () => {
      const tokens = this.readTokens();
      const tokenHash = this.hashToken(token);
      this.writeTokens(tokens.filter(t => !safeEqual(t.tokenHash, tokenHash)));
    });
  }

  removeTokensForUser(userId) {
    withFileLock(this.tokenFile, () => {
      const tokens = this.readTokens();
      this.writeTokens(tokens.filter(t => t.userId !== userId));
    });
  }

  getUserById(id) {
    const user = this.readUsers().find(u => u.id === id);
    return user ? this.sanitizeUser(user) : null;
  }

  sanitizeUser(user) {
    if (!user) return null;
    const { passwordHash, ...safe } = user;
    return safe;
  }

  /**
   * 确保 admin 管理员账号存在且权限正确
   * - 查找 username === 'admin' 的用户
   * - 不存在 → 必须提供 ADMIN_PASSWORD 才创建，否则拒绝启动（不再回退默认密码）
   * - 存在但 role !== 'admin' → 修正为 admin
   * - 存在且 role === 'admin' → 跳过
   */
  ensureAdminUser() {
    withFileLock(this.dataFile, () => this.ensureAdminUserLocked());
  }

  ensureAdminUserLocked() {
    const users = this.readUsers();
    const username = process.env.ADMIN_USERNAME || 'admin';
    const existing = users.find(u => u.username === username);

    if (existing) {
      let changed = false;
      if (existing.role !== 'admin') {
        existing.role = 'admin';
        changed = true;
      }
      // 升级时若管理员仍在使用环境变量中的初始密码，也要求首次登录改密。
      if (existing.mustChangePassword === undefined && process.env.ADMIN_PASSWORD) {
        try {
          if (this.verifyPassword(process.env.ADMIN_PASSWORD, existing.passwordHash)) {
            existing.mustChangePassword = true;
            changed = true;
          }
        } catch (error) {
          // 历史异常哈希不阻塞启动，由登录流程拒绝无效凭据。
        }
      }
      if (changed) {
        existing.updatedAt = new Date().toISOString();
        this.writeUsers(users);
        console.log('[admin] 管理员账号安全状态已更新');
      }
      return;
    }

    const displayName = process.env.ADMIN_DISPLAY_NAME || '管理员';
    const email = process.env.ADMIN_EMAIL || 'admin@example.com';
    const password = process.env.ADMIN_PASSWORD;
    if (!password) {
      throw new Error('未设置 ADMIN_PASSWORD 环境变量：拒绝使用默认密码创建管理员账号。请在 .env 中配置强密码后重启。');
    }

    const now = new Date().toISOString();
    const adminUser = {
      id: `user-admin-${Date.now().toString(36)}`,
      username,
      displayName,
      email: email.toLowerCase().trim(),
      passwordHash: this.hashPassword(password),
      avatar: '',
      role: 'admin',
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now
    };

    users.push(adminUser);
    this.writeUsers(users);

    console.log('[admin] 管理员账号已创建');
  }

  /**
   * 更新用户密码
   */
  updateUserPassword(userId, newHashedPassword) {
    withFileLock(this.dataFile, () => {
      const users = this.readUsers();
      const index = users.findIndex(u => u.id === userId);
      if (index === -1) {
        const err = new Error('用户不存在');
        err.status = 404;
        throw err;
      }
      users[index].passwordHash = newHashedPassword;
      users[index].mustChangePassword = false;
      users[index].updatedAt = new Date().toISOString();
      this.writeUsers(users);
    });
    // 改密或重置后撤销该用户全部会话
    this.removeTokensForUser(userId);
  }

  /** @type {string} */
  get tokenFile() {
    return path.join(path.dirname(this.dataFile), 'tokens.json');
  }

  ensureTokensFile() {
    fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
    if (!fs.existsSync(this.tokenFile)) {
      fs.writeFileSync(this.tokenFile, '[]', 'utf8');
    }
  }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

module.exports = { UserService, HttpError };
