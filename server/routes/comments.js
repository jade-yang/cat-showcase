const express = require('express');
const { containsHtmlMarkup } = require('../utils/textSanitizer');

/**
 * 公开评论 DTO：移除内部 userId，按当前登录用户计算 isOwner，
 * 与猫咪接口隐藏 uploaderId 的防关联策略保持一致。
 */
function toPublicComment(comment, viewer) {
  if (!comment || typeof comment !== 'object') return comment;
  const { userId, ...rest } = comment;
  const viewerId = viewer && viewer.id;
  return {
    ...rest,
    isOwner: Boolean(viewerId && userId && viewerId === userId)
  };
}

function createCommentsRouter(commentService, auth, options = {}) {
  const router = express.Router();
  const catService = options.catService;
  const commentLimiter = options.commentLimiter;
  const commentGuards = commentLimiter ? [auth.required, commentLimiter] : [auth.required];

  // GET /api/cats/:catId/comments
  router.get('/cats/:catId/comments', auth.optional, (req, res) => {
    const comments = commentService.getByCatId(req.params.catId)
      .map((comment) => toPublicComment(comment, req.user));
    res.json({ success: true, data: comments });
  });

  // POST /api/cats/:catId/comments
  router.post('/cats/:catId/comments', ...commentGuards, (req, res) => {
    const { content } = req.body || {};

    if (typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ success: false, message: '评论内容不能为空' });
      return;
    }
    if (content.trim().length > 300) {
      res.status(400).json({ success: false, message: '评论内容不能超过300字' });
      return;
    }
    if (containsHtmlMarkup(content)) {
      res.status(400).json({ success: false, message: '评论内容包含不允许的 HTML 标记' });
      return;
    }

    // 评论必须对应真实存在的猫咪：先确认猫存在（不存在时抛出 404）
    if (catService) {
      catService.getById(req.params.catId);
    }

    const comment = commentService.create({
      catId: req.params.catId,
      userId: req.user.id,
      username: req.user.username,
      displayName: req.user.displayName,
      content: content.trim()
    });

    res.status(201).json({ success: true, data: toPublicComment(comment, req.user) });
  });

  // DELETE /api/comments/:commentId
  router.delete('/comments/:commentId', auth.required, (req, res) => {
    try {
      commentService.delete(req.params.commentId, req.user.id, req.user.role);
      res.json({ success: true });
    } catch (error) {
      if (error.status) {
        res.status(error.status).json({ success: false, message: error.message });
      } else {
        console.error(error);
        res.status(500).json({ success: false, message: '删除评论失败' });
      }
    }
  });

  return router;
}

module.exports = createCommentsRouter;
