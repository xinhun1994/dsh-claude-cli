// @AI-Begin Tf3mQ 20261113 DSH
/**
 * `dsh-claude-cli` 的纯文本工具集：Host 与 Client 之间共享的字符串/数字规范化逻辑。
 *
 * 这里只放没有副作用的小函数，方便单测直接覆盖。
 */

/**
 * 判断是否为普通对象（非 null、非数组、非类实例）。
 * @param {unknown} value 待判断值。
 * @returns {boolean} 普通对象返回 true。
 */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把任意异常收敛成可展示的中文短句。
 * @param {unknown} error 异常或字符串。
 * @returns {string} 非空错误描述。
 */
export function messageOf(error) {
  if (error === null || error === undefined) return '未知错误';
  if (typeof error === 'string') return error === '' ? '未知错误' : error;
  if (isPlainObject(error) && typeof error.message === 'string' && error.message !== '') return error.message;
  try {
    const text = String(error);
    return text === '' ? '未知错误' : text;
  } catch {
    return '未知错误';
  }
}

/**
 * 把多行文本压成一行（折叠空白）并按上限截断。
 * @param {unknown} value 原始值。
 * @param {number} [max] 最大字符数，默认 120。
 * @returns {string} 单行文本。
 */
export function oneLine(value, max = 120) {
  const text = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  const flat = text.replace(/\s+/g, ' ').trim();
  return truncate(flat, max);
}

/**
 * 按字符数截断并补省略标记。
 * @param {unknown} value 原始值。
 * @param {number} max 最大字符数（含省略号）。
 * @returns {string} 截断后的文本。
 */
export function truncate(value, max) {
  const text = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  const limit = Number.isFinite(max) && max > 1 ? Math.floor(max) : 0;
  if (limit === 0 || text.length <= limit) return text;
  return text.slice(0, limit - 1) + '…';
}

/**
 * 把毫秒时长格式化成 `12.3s` / `1m02s` / `1h05m` 形式。
 * @param {number} ms 毫秒数。
 * @returns {string} 时长文本；非法输入返回空串。
 */
export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return Math.round(value) + 'ms';
  const seconds = value / 1000;
  if (seconds < 60) return seconds.toFixed(1) + 's';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return minutes + 'm' + String(total % 60).padStart(2, '0') + 's';
  const hours = Math.floor(minutes / 60);
  return hours + 'h' + String(minutes % 60).padStart(2, '0') + 'm';
}

/**
 * 把美元金额格式化成 `$0.1271` 形式。
 * @param {number} usd 金额。
 * @returns {string} 金额文本；非法或 0 返回空串。
 */
export function formatCost(usd) {
  const value = Number(usd);
  if (!Number.isFinite(value) || value <= 0) return '';
  return '$' + value.toFixed(4);
}

/**
 * 生成人类可读的时间戳（`HH:MM:SS`，本地时区）。
 * @param {number} at 毫秒时间戳。
 * @returns {string} 时间文本。
 */
export function formatClock(at) {
  const value = Number(at);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

/**
 * 把未知值安全转成字符串（对象转 JSON，失败给空串）。
 * @param {unknown} value 原始值。
 * @returns {string} 字符串。
 */
export function safeString(value) {  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}
// @AI-End Tf3mQ 20261113 DSH

// @AI-Begin S1mJ9 20261113 DSH
/**
 * 归一化会话 id：去空白、去 `session-`/`session_` 前缀、转小写。
 * 工具侧记录的 ownerSessionId 与面板拿到的 SessionId 前缀形态可能不同，
 * 所以匹配前统一处理，避免「明明是本会话的任务却显示不出来」。
 * @param {unknown} value 原始会话 id。
 * @returns {string} 归一化后的会话 id，取不到为空串。
 */
function normalizeSessionId(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw.replace(/^session[-_]/i, '').toLowerCase();
}

/**
 * 判断两个会话 id 是否指向同一个会话。
 * 规则：归一化后相等；或一方是另一方的截断前缀且较短者至少 8 位。
 * @param {unknown} left 会话 id 之一（通常是 job 的 ownerSessionId）。
 * @param {unknown} right 会话 id 之二（通常是 `/state?sessionId=`）。
 * @returns {boolean} 是否同一会话。
 */
export function sameSessionId(left, right) {
  const a = normalizeSessionId(left);
  const b = normalizeSessionId(right);
  if (a === '' || b === '') return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.length >= 8 && longer.startsWith(shorter);
}
// @AI-End S1mJ9 20261113 DSH
