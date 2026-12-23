const express = require('express');
const { checkAdmin } = require('../middleware/checkAdmin');
const { paginateList } = require('../utils/pagination');
const { containsHtmlMarkup } = require('../utils/textSanitizer');

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// Express 5 对重复查询参数会返回数组；仅取首个字符串值，忽略其他类型
function firstQueryValue(value) {
  if (Array.isArray(value)) {
    return value.find((item) => typeof item === 'string') || '';
  }
  return typeof value === 'string' ? value : '';
}

const USER_SORT_FIELDS = new Set(['username', 'createdAt']);
const USER_SORT_ORDERS = new Set(['asc', 'desc']);

function parseUserSort(rawSort) {
  const [field, order] = firstQueryValue(rawSort).split('-');
  if (USER_SORT_FIELDS.has(field) && USER_SORT_ORDERS.has(order)) {
    return { field, order };
  }
  return { field: 'createdAt', order: 'desc' };
}

/**
 * 创建管理员路由
 * 所有路由需要 auth.required + checkAdmin 双重保护
 */
function createAdminRouter(catService, commentService, userService, auth) {
  const router = express.Router();

  // 所有管理员路由先验证登录 + 管理员权限
  router.use(auth.required);
  router.use(checkAdmin);

  // GET /api/admin/cats - 管理员猫咪列表（默认每页 100 条）
  router.get('/cats', (req, res) => {
    const page = catService.listPage(req.query);
    res.json({ success: true, data: page.items, pagination: page.pagination });
  });

  // POST /api/admin/cats - 管理员新增猫咪
  router.post('/cats', (req, res) => {
    // Express 5：未解析请求体时 req.body 为 undefined，按空对象处理
    const body = req.body || {};
    const { isSystemCat, uploaderId, uploaderName } = body;

    // 管理员可选择设置为系统猫咪（非用户上传）
    const payload = { ...body };
    if (isSystemCat) {
      payload.uploadedByUser = false;
      delete payload.uploaderId;
      delete payload.uploaderName;
    } else {
      payload.uploadedByUser = true;
      payload.uploaderId = uploaderId || req.user.id;
      payload.uploaderName = uploaderName || req.user.displayName;
    }

    const cat = catService.create(payload);
    res.status(201).json({ success: true, data: cat });
  });

  // PUT /api/admin/cats/:id - 管理员编辑任意猫咪
  router.put('/cats/:id', (req, res) => {
    const cat = catService.update(req.params.id, req.body);
    res.json({ success: true, data: cat });
  });

  // DELETE /api/admin/cats/:id - 管理员删除任意猫咪
  router.delete('/cats/:id', async (req, res) => {
    const catId = req.params.id;

    // 先删除关联评论
    try {
      if (commentService) {
        commentService.deleteByCatId(catId);
      }
    } catch (e) {
      // 评论删除失败不阻塞猫咪删除
    }

    catService.delete(catId);
    res.json({ success: true, message: '猫咪及关联数据已删除' });
  });

  // GET /api/admin/stats - 管理面板统计数据
  router.get('/stats', (req, res) => {
    const cats = catService.list();
    const totalCats = cats.length;
    let totalLikes = 0;
    let totalFavorites = 0;
    let totalShares = 0;
    let totalViews = 0;
    let totalGameInteractions = 0;

    // 等级分布统计
    const levelCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    cats.forEach((cat) => {
      totalLikes += cat.likes || 0;
      totalFavorites += cat.favorites || 0;
      totalShares += cat.shares || 0;
      totalViews += cat.views || 0;
      totalGameInteractions += cat.gameInteractions || 0;

      const lvl = Math.min(Math.max(cat.level || 1, 1), 6);
      levelCounts[lvl] = (levelCounts[lvl] || 0) + 1;
    });

    res.json({
      success: true,
      data: {
        totalCats,
        totalLikes,
        totalFavorites,
        totalShares,
        totalViews,
        totalGameInteractions,
        levelCounts
      }
    });
  });

  // PUT /api/admin/change-password - 管理员修改密码
  router.put('/change-password', (req, res) => {
    const { oldPassword, newPassword, confirmPassword } = req.body || {};

    // 校验
    if (
      typeof oldPassword !== 'string' || typeof newPassword !== 'string' || typeof confirmPassword !== 'string' ||
      !oldPassword || !newPassword || !confirmPassword
    ) {
      res.status(400).json({ success: false, message: '请填写完整密码信息' });
      return;
    }
    if (newPassword.length < 6) {
      res.status(400).json({ success: false, message: '新密码至少 6 位' });
      return;
    }
    if (newPassword.length > 128 || oldPassword.length > 128) {
      res.status(400).json({ success: false, message: '密码不能超过128位' });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ success: false, message: '两次输入的新密码不一致' });
      return;
    }
    if (oldPassword === newPassword) {
      res.status(400).json({ success: false, message: '新密码不能和旧密码相同' });
      return;
    }

    try {
      const users = userService.readUsers();
      const user = users.find(u => u.id === req.user.id);
      if (!user) {
        res.status(404).json({ success: false, message: '用户不存在' });
        return;
      }

      // 校验旧密码
      if (!userService.verifyPassword(oldPassword, user.passwordHash)) {
        res.status(400).json({ success: false, message: '旧密码错误' });
        return;
      }

      // 哈希新密码并更新
      const newHash = userService.hashPassword(newPassword);
      userService.updateUserPassword(req.user.id, newHash);

      // 使当前 token 失效
      userService.removeToken(req.token);

      res.json({ success: true, message: '密码修改成功，请重新登录' });
    } catch (error) {
      if (error.status) {
        res.status(error.status).json({ success: false, message: error.message });
      } else {
        console.error(error);
        res.status(500).json({ success: false, message: '密码修改失败' });
      }
    }
  });

  // ==================== 用户管理 ====================

  // GET /api/admin/users - 列出所有用户（不含 passwordHash）
  router.get('/users', (req, res) => {
    const users = userService.readUsers().map(u => userService.sanitizeUser(u));
    const keyword = firstQueryValue(req.query.keyword).toLowerCase().trim();

    let list = users;
    if (keyword) {
      list = list.filter(u =>
        u.username.toLowerCase().includes(keyword) ||
        u.email.toLowerCase().includes(keyword) ||
        (u.displayName || '').toLowerCase().includes(keyword)
      );
    }

    const { field, order } = parseUserSort(req.query.sort);
    list.sort((a, b) => {
      let r = 0;
      if (field === 'username') r = a.username.localeCompare(b.username, 'zh-CN');
      else r = new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      return order === 'asc' ? r : -r;
    });

    const page = paginateList(list, req.query);
    res.json({ success: true, data: page.items, pagination: page.pagination });
  });

  // GET /api/admin/users/:id - 单个用户详情
  router.get('/users/:id', (req, res) => {
    const user = userService.sanitizeUser(
      userService.readUsers().find(u => u.id === req.params.id)
    );
    if (!user) {
      res.status(404).json({ success: false, message: '用户不存在' });
      return;
    }
    res.json({ success: true, data: user });
  });

  // PUT /api/admin/users/:id - 编辑用户信息（文件锁内原子读改写）
  router.put('/users/:id', (req, res) => {
    const { displayName, email } = req.body || {};
    const updated = userService.transactUsers((users) => {
      const index = users.findIndex(u => u.id === req.params.id);
      if (index === -1) throw httpError(404, '用户不存在');
      const target = users[index];

      // 不允许修改其他管理员
      if (target.role === 'admin' && target.id !== req.user.id) {
        throw httpError(403, '不能修改其他管理员账号');
      }

      if (displayName !== undefined) {
        if (typeof displayName !== 'string') {
          throw httpError(400, '昵称格式不正确');
        }
        const trimmedDisplayName = displayName.trim().slice(0, 40);
        if (containsHtmlMarkup(trimmedDisplayName)) {
          throw httpError(400, '输入包含不允许的 HTML 标记');
        }
        target.displayName = trimmedDisplayName;
      }
      if (email !== undefined) {
        if (typeof email !== 'string') {
          throw httpError(400, '邮箱格式不正确');
        }
        const newEmail = email.toLowerCase().trim();
        if (!newEmail || newEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
          throw httpError(400, '邮箱格式不正确');
        }
        if (users.some(u => u.email.toLowerCase() === newEmail && u.id !== target.id)) {
          throw httpError(400, '该邮箱已被使用');
        }
        target.email = newEmail;
      }
      target.updatedAt = new Date().toISOString();

      return userService.sanitizeUser(target);
    });

    res.json({ success: true, data: updated });
  });

  // PATCH /api/admin/users/:id/reset-password - 重置用户密码
  router.patch('/users/:id/reset-password', (req, res) => {
    const users = userService.readUsers();
    const target = users.find(u => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ success: false, message: '用户不存在' });
      return;
    }
    if (target.role === 'admin') {
      res.status(403).json({ success: false, message: '不能重置其他管理员的密码' });
      return;
    }

    const { newPassword, confirmPassword } = req.body || {};
    if (
      typeof newPassword !== 'string' || typeof confirmPassword !== 'string' ||
      !newPassword || !confirmPassword
    ) {
      res.status(400).json({ success: false, message: '请填写新密码' });
      return;
    }
    if (newPassword.length < 6) {
      res.status(400).json({ success: false, message: '新密码至少 6 位' });
      return;
    }
    if (newPassword.length > 128) {
      res.status(400).json({ success: false, message: '新密码不能超过128位' });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ success: false, message: '两次输入的密码不一致' });
      return;
    }

    userService.updateUserPassword(target.id, userService.hashPassword(newPassword));
    res.json({ success: true, message: '密码已重置' });
  });

  // DELETE /api/admin/users/:id - 删除用户及其猫咪（文件锁内原子读改写）
  router.delete('/users/:id', (req, res) => {
    const result = userService.transactUsers((users) => {
      const index = users.findIndex(u => u.id === req.params.id);
      if (index === -1) throw httpError(404, '用户不存在');
      const target = users[index];
      if (target.role === 'admin') throw httpError(403, '不能删除管理员账号');

      // 删除该用户上传的猫咪及关联评论
      const userCats = catService.list().filter(c => c.uploaderId === target.id);
      userCats.forEach(c => {
        try { if (commentService) commentService.deleteByCatId(c.id); } catch (e) {}
        catService.delete(c.id);
      });

      users.splice(index, 1);

      // 撤销该用户全部会话，避免残留令牌继续访问
      userService.removeTokensForUser(target.id);

      return { username: target.username, catCount: userCats.length };
    });

    res.json({
      success: true,
      message: `已删除用户 ${result.username} 及其 ${result.catCount} 只猫咪`
    });
  });

  return router;
}

module.exports = createAdminRouter;
