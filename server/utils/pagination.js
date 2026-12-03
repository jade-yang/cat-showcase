const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 100;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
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
