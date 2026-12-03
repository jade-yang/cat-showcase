const fs = require('node:fs');

const DEFAULT_TIMEOUT_MS = 2000;
const STALE_LOCK_MS = 30 * 1000;
const RETRY_INTERVAL_MS = 5;

/**
 * 同步等待指定毫秒。Node 主线程允许 Atomics.wait，
 * 用于在极短的锁竞争窗口内让出 CPU，而不阻塞在 Promise 上。
 */
function sleepSync(ms) {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(cell, 0, 0, ms);
}

/**
 * 跨进程文件锁：在目标文件旁创建 `<file>.lock`，成功创建即持有锁。
 * - 原子写（temp + rename）保证文件本身不会写坏；
 * - 本锁保证「读-改-写」在进程内与跨进程都串行，避免丢更新；
 * - 进程崩溃遗留的锁超过 STALE_LOCK_MS 会被清理；
 * - 等待超时抛出 409，交由路由/统一错误处理返回可读提示。
 */
function withFileLock(targetFile, fn, options = {}) {
  const lockPath = `${targetFile}.lock`;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const staleMs = Number(options.staleMs) > 0 ? Number(options.staleMs) : STALE_LOCK_MS;
  const startedAt = Date.now();
  let fd = null;

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, `${process.pid}@${new Date().toISOString()}`);
      } catch (writeError) {
        // 锁内容仅用于排查，写入失败不影响锁本身
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;

      // 清理崩溃进程遗留的过期锁
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch (statError) {
        // 锁恰好被释放，直接重试
        continue;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        const timeoutError = new Error('数据文件正忙，请稍后重试');
        timeoutError.status = 409;
        throw timeoutError;
      }
      sleepSync(RETRY_INTERVAL_MS);
    }
  }

  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (error) { /* 忽略关闭失败 */ }
    try { fs.unlinkSync(lockPath); } catch (error) { /* 锁文件可能已被清理 */ }
  }
}

module.exports = { withFileLock };
