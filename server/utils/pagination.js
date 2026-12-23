const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 100;

// Express 5 对重复查询参数会返回数组；取首个字符串值，避免 Number([...]) 产生意外结果
function firstValue(value) {
  if (Array.isArray(value)) {
    return value.find((item) => typeof item === 'string');
  }
  return value;
}

function positiveInteger(value, fallback) {
  const candidate = firstValue(value);
  if (typeof candidate !== 'string' && typeof candidate !== 'number') {
    return fallback;
  }
  const parsed = Number(candidate);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function paginateList(items, query = {}) {
  const limit = Math.min(positiveInteger(query.limit, DEFAULT_LIMIT), MAX_LIMIT);
  const offset = positiveInteger(query.offset, 0);
  const page = items.slice(offset, offset + limit);
  return {
    items: page,
    pagination: {
      limit,
      offset,
      total: items.length,
      hasMore: offset + page.length < items.length
    }
  };
}

module.exports = { paginateList, DEFAULT_LIMIT, MAX_LIMIT };
