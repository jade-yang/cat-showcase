/**
 * 公开猫咪响应的 DTO 裁剪：
 * - 移除内部上传者 ID（uploaderId），避免公开接口暴露可关联的内部用户标识
 * - 根据当前登录用户计算 isOwner，供前端判断编辑/删除权限
 * - 保留 uploaderName 等既有公开展示字段
 * 内部存储与鉴权仍使用原始对象的 uploaderId。
 */
function toPublicCat(cat, viewer) {
  if (!cat || typeof cat !== 'object') return cat;
  const { uploaderId, ...rest } = cat;
  const viewerId = viewer && viewer.id;
  return {
    ...rest,
    isOwner: Boolean(viewerId && uploaderId && uploaderId === viewerId)
  };
}

function toPublicCats(cats, viewer) {
  return (Array.isArray(cats) ? cats : []).map((cat) => toPublicCat(cat, viewer));
}

module.exports = { toPublicCat, toPublicCats };
