const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');

// Sharp 懒加载：仅在真正处理图片时才 require，避免 libvips 在空闲进程常驻内存
// （实测常驻 +~10MB RSS / external，且默认内部缓存上限 50MB）。
let sharpModule = null;
function loadSharp() {
  if (!sharpModule) {
    sharpModule = require('sharp');
    sharpModule.concurrency(1); // 单实例小内存部署，限制并行线程的额外缓冲
    sharpModule.cache(false); // 关闭默认 50MB 内存缓存，避免处理过的图片副本滞留进程
  }
  return sharpModule;
}

// 串行化图片处理：避免多张大图同时解码导致峰值内存叠加（解码位图可达数十 MB/张）
let sharpChain = Promise.resolve();
function withSharpLimit(task) {
  const run = sharpChain.then(task, task);
  sharpChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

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
  const sharp = loadSharp();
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
        const error = new Error('仅支持 jpg、jpeg、png、webp 图片');
        error.userMessage = error.message;
        cb(error);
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
          error.userMessage = `图片不能超过 ${MAX_FILE_SIZE / 1024 / 1024}MB`;
        } else if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
          error.userMessage = '一次只能上传一张图片';
        } else if (typeof error.code === 'string' && error.code.startsWith('LIMIT_')) {
          error.userMessage = '上传内容超出限制';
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
      // 声明的 MIME 必须与文件头识别的真实格式一致，拒绝伪造 Content-Type
      if (detected.mime !== req.file.mimetype) {
        res.status(400).json({ success: false, message: '文件内容与声明的图片类型不一致' });
        return;
      }

      let reencoded;
      try {
        reencoded = await withSharpLimit(() => reencodeImage(req.file.buffer));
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
