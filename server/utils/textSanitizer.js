/**
 * 服务端 HTML 标记检测（纵深防御）：
 * - 前端渲染已统一 escapeHTML/escapeText/esc；
 * - 服务端额外拒绝包含 HTML 标签起始形态的用户输入，避免危险标记进入存储；
 * - 普通文本、中文、引号、常见符号（如 "1 < 2"、a > b）不受影响。
 */
const HTML_MARKUP_PATTERN = /<\/?[A-Za-z!?]/;

function containsHtmlMarkup(value) {
  return typeof value === 'string' && HTML_MARKUP_PATTERN.test(value);
}

module.exports = { containsHtmlMarkup };
