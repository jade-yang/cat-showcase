const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_INPUT_PIXELS = 40_000_000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * 通过文件头（魔数）识别真实图片类型，不信任客户端声明的 mimetype。
 * 返回 null 表示不是允许的图片格式。
 */
function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }

  return null;
}

async function reencodeImage(buffer) {
  const image = sharp(buffer, {
    limitInputPixels: MAX_INPUT_PIXELS,
    pages: 1,
    failOn: 'error'
  });
  const metadata = await image.metadata();
  if (!metadata || !['jpeg', 'png', 'webp'].includes(metadata.format)) {
    throw new Error('不支持的图片格式');
  }

  const { data, info } = await image
    .rotate()
    .resize({
      width: MAX_IMAGE_DIMENSION,
      height: MAX_IMAGE_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true
    })
    .webp({ quality: 82, effort: 4 })
    .toBuffer({ resolveWithObject: true });

  if (!data.length || info.size > MAX_FILE_SIZE) {
    throw new Error('图片处理后超出大小限制');
  }
  return { data, ext: '.webp', mime: 'image/webp' };
}

function createUploadRouter(uploadDir, auth, options = {}) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const uploadLimiter = options.uploadLimiter;

  // 先收进内存，等魔数校验通过后再落盘，避免伪造 MIME 的文件写入磁盘
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 10 },
    fileFilter: (req, file, cb) => {
      if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        cb(new Error('仅支持 jpg、jpeg、png、webp 图片'));
        return;
      }
      cb(null, true);
    }
  });

  const router = express.Router();

  const guards = uploadLimiter ? [auth.required, uploadLimiter] : [auth.required];

  router.post('/', ...guards, (req, res, next) => {
    upload.single('image')(req, res, async (error) => {
      if (error) {
        error.status = 400;
        if (error.code === 'LIMIT_FILE_SIZE') {
          error.message = `图片不能超过 ${MAX_FILE_SIZE / 1024 / 1024}MB`;
          error.userMessage = error.message;
        }
        next(error);
        return;
      }
      if (!req.file) {
        res.status(400).json({ success: false, message: '请选择要上传的图片' });
        return;
      }

      const detected = detectImageType(req.file.buffer);
      if (!detected) {
        res.status(400).json({ success: false, message: '文件内容不是有效的 jpg/png/webp 图片' });
        return;
      }

      let reencoded;
      try {
        reencoded = await reencodeImage(req.file.buffer);
      } catch (reencodeError) {
        res.status(400).json({ success: false, message: '图片内容无效、尺寸过大或处理后超出限制' });
        return;
      }

      // 文件名与扩展名完全由服务端生成；只落盘重编码后的 WebP，不保留原始字节
      const filename = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${reencoded.ext}`;
      try {
        fs.writeFileSync(path.join(uploadDir, filename), reencoded.data, { mode: 0o644 });
      } catch (writeError) {
        console.error(writeError);
        res.status(500).json({ success: false, message: '图片保存失败' });
        return;
      }

      const publicPath = `/uploads/${filename}`;
      res.status(201).json({ success: true, data: { path: publicPath }, path: publicPath });
    });
  });

  return router;
}

module.exports = createUploadRouter;
module.exports.detectImageType = detectImageType;
