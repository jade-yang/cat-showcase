const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyGrowth } = require('../utils/growth');
const { withFileLock } = require('../utils/fileLock');
const { paginateList } = require('../utils/pagination');
const { containsHtmlMarkup } = require('../utils/textSanitizer');
const { InteractionLedger } = require('./interactionLedger');

const EDITABLE_FIELDS = ['name', 'breed', 'age', 'traits', 'favorite', 'desc', 'img'];
const STAT_FIELDS = ['likes', 'favorites', 'shares', 'views', 'gameInteractions'];
const SORT_FIELDS = new Set(['name', 'age', 'likes', 'createdAt', 'exp']);
const MAX_TRAITS = 12;
const MAX_TRAIT_LENGTH = 40;
const MAX_HTTP_IMAGE_URL_LENGTH = 2048;
const MAX_DATA_IMAGE_LENGTH = Math.floor(1.5 * 1024 * 1024);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class CatService {
  constructor({ dataFile, seedData = [], interactionsFile }) {
    this.dataFile = dataFile;
    this.seedData = seedData;
    this.ledger = new InteractionLedger({
      dataFile: interactionsFile || path.join(path.dirname(dataFile), 'interactions.json')
    });
    // 读缓存：以文件 stat(mtime+ctime+size) 为键，未变更时直接返回内存副本，
    // 避免每次请求都全量读盘 + JSON.parse + normalizeCat（含 growth 计算）。
    // 外部直接改文件（测试、管理员手动编辑）会改变 stat，下次读自动失效重载。
    this._cache = null;
    this._cacheKey = '';
    this.ensureDataFile();
  }

  _statKey(stat) {
    return stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : '';
  }

  ensureDataFile() {
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    if (!fs.existsSync(this.dataFile)) {
      this.writeCats(this.seedData.map((cat) => this.normalizeCat(cat)));
    }
  }

  readCats() {
    let stat = null;
    try {
      stat = fs.statSync(this.dataFile);
    } catch (error) {
      // 文件缺失时走原有错误路径
    }
    const key = this._statKey(stat);
    if (this._cache && key && key === this._cacheKey) {
      return this._cache;
    }

    try {
      const raw = fs.readFileSync(this.dataFile, 'utf8');
      const parsed = raw.trim() ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) {
        throw new HttpError(500, '猫咪数据文件格式错误');
      }
      const cats = parsed.map((cat) => this.normalizeCat(cat));
      this._cache = cats;
      try {
        this._cacheKey = this._statKey(fs.statSync(this.dataFile));
      } catch (error) {
        this._cacheKey = '';
      }
      return cats;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, '读取猫咪数据失败');
    }
  }

  writeCats(cats) {
    const normalized = cats.map((cat) => this.normalizeCat(cat));
    const tempFile = `${this.dataFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(normalized, null, 2), 'utf8');
    fs.renameSync(tempFile, this.dataFile);
    // 回写后刷新缓存键，下次读直接命中新副本
    this._cache = normalized;
    try {
      this._cacheKey = this._statKey(fs.statSync(this.dataFile));
    } catch (error) {
      this._cacheKey = '';
    }
    return normalized;
  }

  filterAndSort(query = {}) {
    // slice 复制一份再过滤/排序：sort 原地修改数组，直接用读缓存会污染缓存顺序，该顺序还可能被后续写操作固化到数据文件
    let cats = this.readCats().slice();
    const keyword = typeof query.keyword === 'string' ? query.keyword.trim().toLowerCase() : '';
    const trait = typeof query.trait === 'string' ? query.trait.trim() : '';
    const sort = SORT_FIELDS.has(query.sort) ? query.sort : '';
    const order = query.order === 'asc' ? 'asc' : 'desc';

    if (keyword) {
      cats = cats.filter((cat) =>
        cat.name.toLowerCase().includes(keyword) ||
        cat.breed.toLowerCase().includes(keyword)
      );
    }

    if (trait) {
      cats = cats.filter((cat) => cat.traits.includes(trait));
    }

    if (sort) {
      cats.sort((a, b) => {
        let result = 0;
        if (sort === 'name') {
          result = a.name.localeCompare(b.name, 'zh-CN');
        } else if (sort === 'createdAt') {
          result = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        } else {
          result = Number(a[sort] || 0) - Number(b[sort] || 0);
        }
        return order === 'asc' ? result : -result;
      });
    }

    return cats;
  }

  // 内部统计、归属校验等场景仍需完整数据；显式传入分页参数时才截断。
  list(query = {}) {
    const cats = this.filterAndSort(query);
    if (query.limit !== undefined || query.offset !== undefined) {
      return paginateList(cats, query).items;
    }
    return cats;
  }

  // API 列表始终使用默认上限，并返回分页元数据。
  listPage(query = {}) {
    return paginateList(this.filterAndSort(query), query);
  }

  getById(id) {
    const cat = this.readCats().find((item) => item.id === id);
    if (!cat) {
      throw new HttpError(404, '猫咪不存在');
    }
    return cat;
  }

  create(payload) {
    return withFileLock(this.dataFile, () => {
      const cats = this.readCats();
      const now = new Date().toISOString();
      const data = this.validatePayload(payload, { partial: false });
      const uploadedByUser = payload.uploadedByUser !== false;
      const cat = this.normalizeCat({
        id: this.generateId(),
        ...data,
        likes: 0,
        favorites: 0,
        shares: 0,
        views: 0,
        gameInteractions: 0,
        uploadedByUser,
        uploaderId: uploadedByUser ? payload.uploaderId || undefined : undefined,
        uploaderName: uploadedByUser ? payload.uploaderName || undefined : undefined,
        createdAt: now,
        updatedAt: now
      });

      cats.push(cat);
      this.writeCats(cats);
      return cat;
    });
  }

  update(id, payload) {
    return withFileLock(this.dataFile, () => {
      const cats = this.readCats();
      const index = cats.findIndex((cat) => cat.id === id);
      if (index === -1) {
        throw new HttpError(404, '猫咪不存在');
      }

      const data = this.validatePayload(payload, { partial: true });
      const updated = this.normalizeCat({
        ...cats[index],
        ...data,
        id: cats[index].id,
        createdAt: cats[index].createdAt,
        updatedAt: new Date().toISOString()
      });

      cats[index] = updated;
      this.writeCats(cats);
      return updated;
    });
  }

  delete(id) {
    return withFileLock(this.dataFile, () => {
      const cats = this.readCats();
      const index = cats.findIndex((cat) => cat.id === id);
      if (index === -1) {
        throw new HttpError(404, '猫咪不存在');
      }
      cats.splice(index, 1);
      this.writeCats(cats);
    });
  }

  patchStats(id, payload, userId) {
    return withFileLock(this.dataFile, () => {
      const increments = validateStatsPayload(payload);
      if (!userId) {
        throw new HttpError(401, '请先登录');
      }
      const cats = this.readCats();
      const index = cats.findIndex((cat) => cat.id === id);
      if (index === -1) {
        throw new HttpError(404, '猫咪不存在');
      }
      // 先做用户维度去重，只有真正生效的增量才写入聚合计数与 EXP
      const applied = this.ledger.apply(id, userId, increments);
      if (Object.keys(applied).length === 0) {
        return cats[index];
      }
      const next = { ...cats[index] };
      Object.entries(applied).forEach(([field, value]) => {
        next[field] = Math.max(0, Number(next[field] || 0) + value);
      });
      next.updatedAt = new Date().toISOString();
      cats[index] = this.normalizeCat(next);
      this.writeCats(cats);
      return cats[index];
    });
  }

  validatePayload(payload, { partial }) {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new HttpError(400, '请求参数不正确');
    }
    const source = payload;
    const data = {};

    EDITABLE_FIELDS.forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(source, field)) {
        data[field] = source[field];
      }
    });

    if (!partial || Object.prototype.hasOwnProperty.call(data, 'name')) {
      data.name = this.requireText(data.name, 'name');
    }
    if (!partial || Object.prototype.hasOwnProperty.call(data, 'breed')) {
      data.breed = this.requireText(data.breed, 'breed');
    }
    if (!partial || Object.prototype.hasOwnProperty.call(data, 'age')) {
      const age = Number(data.age);
      if (!Number.isFinite(age) || age < 0) {
        throw new HttpError(400, 'age 必须是不能小于 0 的数字');
      }
      data.age = age;
    }
    if (!partial || Object.prototype.hasOwnProperty.call(data, 'traits')) {
      if (!Array.isArray(data.traits)) {
        throw new HttpError(400, 'traits 必须是数组');
      }
      data.traits.forEach((trait) => {
        if (containsHtmlMarkup(String(trait))) {
          throw new HttpError(400, '输入包含不允许的 HTML 标记');
        }
      });
      data.traits = [...new Set(
        data.traits.map((trait) => String(trait).trim().slice(0, MAX_TRAIT_LENGTH)).filter(Boolean)
      )].slice(0, MAX_TRAITS);
      if (data.traits.length === 0) {
        throw new HttpError(400, 'traits 至少需要一个');
      }
    }

    if (Object.prototype.hasOwnProperty.call(data, 'favorite')) {
      const favorite = String(data.favorite || '').trim();
      if (containsHtmlMarkup(favorite)) {
        throw new HttpError(400, '输入包含不允许的 HTML 标记');
      }
      data.favorite = favorite.slice(0, 80);
    }

    if (Object.prototype.hasOwnProperty.call(data, 'desc')) {
      const desc = String(data.desc || '').trim();
      if (containsHtmlMarkup(desc)) {
        throw new HttpError(400, '输入包含不允许的 HTML 标记');
      }
      if (desc.length > 300) {
        throw new HttpError(400, 'desc 不能超过 300 字');
      }
      data.desc = desc;
    }

    if (Object.prototype.hasOwnProperty.call(data, 'img')) {
      const rawImg = data.img;
      if (rawImg === undefined || rawImg === null || rawImg === '') {
        data.img = '';
      } else if (typeof rawImg !== 'string') {
        throw new HttpError(400, 'img 必须是字符串');
      } else if (!isValidImageReference(rawImg)) {
        throw new HttpError(400, 'img 必须是 http(s) 图片地址、/uploads 路径或 data:image 图片');
      } else {
        data.img = rawImg;
      }
    }

    return data;
  }

  normalizeCat(cat) {
    const now = new Date().toISOString();
    const rawImg = String(cat.img || '').trim();
    const rawImgAlt = String(cat.imgAlt || '').trim();
    const base = {
      id: String(cat.id || this.generateId()),
      name: String(cat.name || '').trim(),
      breed: String(cat.breed || '').trim(),
      age: Number.isFinite(Number(cat.age)) ? Number(cat.age) : 0,
      ageLabel: String(cat.ageLabel || '').trim().slice(0, 40),
      traits: Array.isArray(cat.traits)
        ? [...new Set(
            cat.traits.map((trait) => String(trait).trim().slice(0, MAX_TRAIT_LENGTH)).filter(Boolean)
          )].slice(0, MAX_TRAITS)
        : [],
      relations: Array.isArray(cat.relations)
        ? cat.relations
            .filter(relation => relation && typeof relation.targetId === 'string' && typeof relation.relationLabel === 'string')
            .map(relation => ({
              targetId: relation.targetId.trim().slice(0, 80),
              relationLabel: relation.relationLabel.trim().slice(0, 40)
            }))
            .filter(relation => relation.targetId && relation.relationLabel)
            .slice(0, 12)
        : [],
      isHidden: Boolean(cat.isHidden),
      favorite: String(cat.favorite || '神秘玩具').trim(),
      desc: String(cat.desc || '').trim(),
      img: rawImg && isValidImageReference(rawImg) ? rawImg : '',
      imgAlt: rawImgAlt && isValidImageReference(rawImgAlt) ? rawImgAlt : '',
      likes: clampStat(cat.likes),
      favorites: clampStat(cat.favorites),
      shares: clampStat(cat.shares),
      views: clampStat(cat.views),
      gameInteractions: clampStat(cat.gameInteractions),
      uploadedByUser: Boolean(cat.uploadedByUser),
      uploaderId: String(cat.uploaderId || '').trim() || undefined,
      uploaderName: String(cat.uploaderName || '').trim() || undefined,
      createdAt: isIsoLike(cat.createdAt) ? cat.createdAt : now,
      updatedAt: isIsoLike(cat.updatedAt) ? cat.updatedAt : now
    };

    if (!base.img) {
      base.img = `https://placehold.co/400x300/FFE8E8/FF9B9B?text=${encodeURIComponent(base.name || 'Cat')}`;
    }
    if (!base.imgAlt) {
      base.imgAlt = base.img;
    }

    return applyGrowth(base);
  }

  requireText(value, field) {
    const text = String(value || '').trim();
    if (!text) {
      throw new HttpError(400, `${field} 必填`);
    }
    if (containsHtmlMarkup(text)) {
      throw new HttpError(400, '输入包含不允许的 HTML 标记');
    }
    return text.slice(0, 80);
  }

  generateId() {
    return `cat-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  }
}

function clampStat(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.round(number));
}

function isIsoLike(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/**
 * 严格校验互动增量：
 * - 仅允许 STAT_FIELDS 中的字段，未知字段（含 exp/level/title/growth* 等）一律 400；
 * - 数值必须是严格的整数类型（拒绝字符串、布尔、浮点、NaN、Infinity、null、数组、对象）；
 * - 除 favorites 允许 -1（取消收藏）外，其余字段只允许 +1；
 * - 全量校验通过后才返回增量，确保不会产生部分写入。
 */
function validateStatsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, '互动数据格式不正确');
  }
  const keys = Object.keys(payload);
  if (keys.length === 0) {
    throw new HttpError(400, '没有可更新的互动数据');
  }
  const increments = {};
  keys.forEach((field) => {
    if (!STAT_FIELDS.includes(field)) {
      throw new HttpError(400, `不支持的互动字段: ${field}`);
    }
    const value = payload[field];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new HttpError(400, `${field} 必须是整数`);
    }
    if (field === 'favorites') {
      if (value !== 1 && value !== -1) {
        throw new HttpError(400, 'favorites 仅支持 1 或 -1');
      }
      increments[field] = value;
      return;
    }
    if (value !== 1) {
      throw new HttpError(400, `${field} 仅支持 +1`);
    }
    increments[field] = 1;
  });
  return increments;
}

function isValidImageReference(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  // 拒绝首尾空白、任意空白/控制字符、引号尖括号与反斜杠伪装
  if (value !== value.trim()) return false;
  if (/[\u0000-\u001f\u007f-\u009f\s]/.test(value)) return false;
  if (/["'<>`\\]/.test(value)) return false;

  if (/^data:/i.test(value)) {
    if (value.length > MAX_DATA_IMAGE_LENGTH) return false;
    // 仅允许 base64 编码的 png/jpeg/webp，明确拒绝 svg+xml、text/html 等
    return /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value);
  }

  if (value.startsWith('//')) return false;

  if (value.startsWith('/uploads/')) {
    const filename = value.slice('/uploads/'.length);
    return filename.length > 0 &&
      filename.length <= 128 &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename) &&
      !filename.includes('..');
  }

  if (value.length > MAX_HTTP_IMAGE_URL_LENGTH) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch (error) {
    return false;
  }
}

module.exports = {
  CatService,
  HttpError,
  isValidImageReference
};
