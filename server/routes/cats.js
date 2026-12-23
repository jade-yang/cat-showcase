const express = require('express');
const { applyGrowth } = require('../utils/growth');
const { toPublicCat, toPublicCats } = require('../utils/catSerializer');

/**
 * 默认拒绝的归属校验：
 * - 管理员放行
 * - 系统猫（uploadedByUser === false）只有管理员可改
 * - 其余必须存在 uploaderId 且与当前用户一致
 */
function canModifyCat(cat, user) {
  if (!cat || !user) return false;
  if (user.role === 'admin') return true;
  if (cat.uploadedByUser === false) return false;
  return Boolean(cat.uploaderId) && cat.uploaderId === user.id;
}

function createCatsRouter(catService, auth, options = {}) {
  const router = express.Router();
  const statsLimiter = options.statsLimiter;
  const statsGuards = statsLimiter ? [auth.required, statsLimiter] : [auth.required];

  router.get('/', auth.optional, (req, res) => {
    const page = catService.listPage(req.query);
    res.json({ success: true, data: toPublicCats(page.items, req.user), pagination: page.pagination });
  });

  router.get('/:id', auth.optional, (req, res) => {
    res.json({ success: true, data: toPublicCat(catService.getById(req.params.id), req.user) });
  });

  // POST - create cat (requires login)
  router.post('/', auth.required, (req, res) => {
    const payload = {
      ...req.body,
      uploadedByUser: true,
      uploaderId: req.user.id,
      uploaderName: req.user.displayName
    };
    const cat = catService.create(payload);
    res.status(201).json({ success: true, data: toPublicCat(cat, req.user) });
  });

  // PUT - update cat (uploader or admin only, deny by default)
  router.put('/:id', auth.required, (req, res) => {
    const existing = catService.getById(req.params.id);
    if (!canModifyCat(existing, req.user)) {
      res.status(403).json({ success: false, message: '只能编辑自己上传的猫咪' });
      return;
    }
    const cat = catService.update(req.params.id, req.body);
    res.json({ success: true, data: toPublicCat(cat, req.user) });
  });

  // DELETE - delete cat (uploader or admin only, deny by default)
  router.delete('/:id', auth.required, (req, res) => {
    const existing = catService.getById(req.params.id);
    if (!canModifyCat(existing, req.user)) {
      res.status(403).json({ success: false, message: '只能删除自己上传的猫咪' });
      return;
    }
    catService.delete(req.params.id);
    res.json({ success: true });
  });

  // 互动数据（点赞/收藏/浏览/分享）只接受登录用户写入，并受频次限制
  router.patch('/:id/stats', ...statsGuards, (req, res) => {
    const cat = catService.patchStats(req.params.id, req.body, req.user.id);
    res.json({ success: true, data: toPublicCat(cat, req.user) });
  });

  // PATCH /:id/share - increment shares and update growth
  router.patch('/:id/share', ...statsGuards, (req, res) => {
    const body = req.body;
    const hasUnexpectedBody = body !== undefined && body !== null && !(
      typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0
    );
    if (hasUnexpectedBody) {
      res.status(400).json({ success: false, message: '分享接口不接受额外参数' });
      return;
    }
    const cat = catService.patchStats(req.params.id, { shares: 1 }, req.user.id);
    res.json({ success: true, data: toPublicCat(cat, req.user) });
  });

  return router;
}

module.exports = createCatsRouter;
