// @AI-Begin Xk1aA 20261217 Claude Code
/**
 * 来源地址判定（CONTRACT §5 的安全边界）。
 *
 * 面板路由默认只接受本机回环；当宿主把 Web 监听在局域网 / Tailscale / 容器网桥上时，
 * 浏览器请求的 `remoteAddress` 不是回环地址，面板会拿不到数据。`trustedAddresses`
 * 允许按部署需要放行确定的来源地址。
 *
 * 支持两种写法：
 * - 精确地址：`100.73.254.60`、`fd7a:115c:a1e0::1`、`::ffff:192.168.1.9`；
 * - IPv4 CIDR：`192.168.31.0/24`、`100.64.0.0/10`（IPv6 只支持精确地址）。
 *
 * @module dsh-claude-cli/lib/net
 */

/** 始终视为本机的 `remoteAddress` 集合（IPv4-mapped 形式在比对前已被归一化为点分四段）。 */
export const LOOPBACK_ADDRESSES = Object.freeze(['127.0.0.1', '::1']);

/** IPv4-mapped IPv6 前缀（点分形式与十六进制压缩形式都要认）。 */
const IPV4_MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

/**
 * IPv4 点分四段转 32 位无符号整数。
 * @param {string} address 点分四段地址。
 * @returns {number | null} 合法返回整数，否则 null。
 */
function ipv4ToInt(address) {
  const parts = String(address).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/**
 * 归一化来源地址：去空白、去 `%zone` 后缀、小写，并把 IPv4-mapped IPv6 还原成点分四段，
 * 让同一个来源无论走 IPv4 还是 IPv6 socket 都得到相同字符串。
 * @param {unknown} raw `req.socket.remoteAddress` 一类的原始值。
 * @returns {string} 归一化后的地址；非法输入返回空串。
 */
export function normalizeAddress(raw) {
  if (typeof raw !== 'string') return '';
  let address = raw.trim();
  if (address === '') return '';
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  address = address.toLowerCase();
  const dotted = IPV4_MAPPED_DOTTED.exec(address);
  if (dotted !== null) return dotted[1];
  const hex = IPV4_MAPPED_HEX.exec(address);
  if (hex !== null) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return address;
}

/**
 * 判断一个来源地址是否命中单条放行规则。
 * @param {string} address 已归一化的来源地址。
 * @param {string} rule 放行规则（精确地址或 IPv4 CIDR）。
 * @returns {boolean} 命中返回 true。
 */
function matchesRule(address, rule) {
  const normalizedRule = normalizeAddress(rule);
  if (normalizedRule === '') return false;
  const slash = normalizedRule.indexOf('/');
  if (slash === -1) return address === normalizedRule;
  const base = ipv4ToInt(normalizedRule.slice(0, slash));
  const bits = Number(normalizedRule.slice(slash + 1));
  const value = ipv4ToInt(address);
  if (base === null || value === null) return false;
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (base & mask);
}

/**
 * 判断一条放行规则是否合法（配置期校验用）。
 * @param {unknown} rule 规则原文。
 * @returns {boolean} 合法返回 true。
 */
export function isValidAddressRule(rule) {
  if (typeof rule !== 'string') return false;
  const normalized = normalizeAddress(rule);
  if (normalized === '') return false;
  const slash = normalized.indexOf('/');
  if (slash === -1) {
    // 精确地址：IPv4 走点分校验，其余（IPv6）只要求是十六进制/冒号形态。
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) return ipv4ToInt(normalized) !== null;
    return /^[0-9a-f:]+$/.test(normalized) && normalized.includes(':');
  }
  const base = ipv4ToInt(normalized.slice(0, slash));
  const bits = normalized.slice(slash + 1);
  return base !== null && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
}

/**
 * 判断来源地址是否可信：命中回环集合或 `trustedAddresses` 中的任一规则。
 *
 * @param {string | null | undefined} remoteAddress 请求的来源地址。
 * @param {readonly string[]} [trustedAddresses] 额外放行的地址 / CIDR 规则。
 * @returns {boolean} 可信返回 true。
 */
export function isTrustedAddress(remoteAddress, trustedAddresses = []) {
  const address = normalizeAddress(remoteAddress);
  if (address === '') return false;
  if (LOOPBACK_ADDRESSES.includes(address)) return true;
  const rules = Array.isArray(trustedAddresses) ? trustedAddresses : [];
  for (const rule of rules) {
    if (matchesRule(address, rule)) return true;
  }
  return false;
}
// @AI-End Xk1aA 20261217 Claude Code
