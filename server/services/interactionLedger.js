const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../utils/fileLock');

const LEDGER_FIELDS = ['likes', 'favorites', 'shares', 'views', 'gameInteractions'];

function emptyUserRecord() {
  return { likes: false, favorites: false, shares: false, views: false, gameInteractions: false };
}

/**
 * 用户维度互动账本：
 * - 记录每个用户对每只猫的 likes/favorites/shares/views/gameInteractions 是否已计入；
 * - likes/shares/views/gameInteractions 每个用户对每只猫仅计 1 次（幂等）；
 * - favorites 支持 +1（收藏）与 -1（取消收藏），状态与计数保持一致；
 * - 独立 JSON 文件 + 文件锁 + 原子写，与 cats.json 同目录（Docker data volume 内）。
 */
class InteractionLedger {
  constructor({ dataFile }) {
    if (!dataFile) {
      throw new Error('InteractionLedger: dataFile 必填');
    }
    this.dataFile = dataFile;
    this.ensureDataFile();
  }

  ensureDataFile() {
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    if (!fs.existsSync(this.dataFile)) {
      fs.writeFileSync(this.dataFile, '{}', 'utf8');
    }
  }

  readLedger() {
    try {
      const raw = fs.readFileSync(this.dataFile, 'utf8');
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      const readError = new Error('读取互动记录失败');
      readError.status = 500;
      throw readError;
    }
  }

  writeLedger(ledger) {
    const tempFile = `${this.dataFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(ledger, null, 2), 'utf8');
    fs.renameSync(tempFile, this.dataFile);
  }

  /**
   * 应用一次互动变更，返回真正生效的增量；重复/无效方向返回 {}。
   * 调用方需持有猫咪数据文件锁，确保账本与聚合计数一致。
   */
  apply(catId, userId, increments) {
    if (!catId || !userId) return {};
    return withFileLock(this.dataFile, () => {
      const ledger = this.readLedger();
      const catEntry = ledger[catId] && typeof ledger[catId] === 'object' ? ledger[catId] : {};
      const userKey = String(userId);
      const record = catEntry[userKey] && typeof catEntry[userKey] === 'object'
        ? { ...emptyUserRecord(), ...catEntry[userKey] }
        : emptyUserRecord();
      const applied = {};
      for (const field of LEDGER_FIELDS) {
        const delta = increments[field];
        if (!delta) continue;
        if (field === 'favorites') {
          if (delta === 1 && !record.favorites) {
            record.favorites = true;
            applied.favorites = 1;
          } else if (delta === -1 && record.favorites) {
            record.favorites = false;
            applied.favorites = -1;
          }
        } else if (delta === 1 && !record[field]) {
          record[field] = true;
          applied[field] = 1;
        }
      }
      if (Object.keys(applied).length > 0) {
        catEntry[userKey] = record;
        ledger[catId] = catEntry;
        this.writeLedger(ledger);
      }
      return applied;
    });
  }
}

module.exports = { InteractionLedger, LEDGER_FIELDS };
