// @AI-Begin Vr3kM 20261118 Claude Code
/**
 * Claude Code 版本检查（CONTRACT §5.5）：比较本机 CLI 版本与 npm registry 最新版。
 *
 * 只依赖 Node 内建 `fetch`，不起子进程、不 spawn npm（本机沙箱下 `npm view` 会 EPERM）。
 * 查询失败不抛错，统一收敛成 `error` 字段；结果在内存里缓存 6 小时，避免频繁打 registry。
 *
 * @module dsh-claude-cli/lib/version
 */

import { detectClaude } from './cli.js';
import { messageOf } from './text.js';

/** npm registry 上 `@anthropic-ai/claude-code` 最新版的元数据地址（返回 JSON，版本在 `.version`）。 */
const LATEST_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest';

/** 单次查询超时（ms）。 */
const DEFAULT_TIMEOUT_MS = 8000;

/** 内存缓存时长（ms）：6 小时。 */
const DEFAULT_CACHE_MS = 6 * 60 * 60 * 1000;

/** 已成功查询到的 registry 结果（失败不缓存，避免把临时网络问题记住 6 小时）。 */
/** @type {{ latest: string, checkedAt: number } | null} */
let cache = null;

/**
 * 清空版本查询缓存（测试与手动强刷用）。
 * @returns {void}
 */
export function resetVersionCache() {
  cache = null;
}

/**
 * 逐段比较两个语义化版本号。
 *
 * 规则：按 `.` 拆段转数字比较；`-beta.1` 之类的预发布后缀整体忽略；缺失段按 0；
 * 任一参数不是字符串或为空串时按版本 `0` 处理。
 *
 * @param {string} a 版本 A。
 * @param {string} b 版本 B。
 * @returns {-1 | 0 | 1} A 小于 / 等于 / 大于 B。
 */
export function compareVersions(a, b) {
  /**
   * 取版本的数字段。
   * @param {string} value 原始版本号。
   * @returns {number[]} 数字段数组。
   */
  function parse(value) {
    if (typeof value !== 'string') return [0];
    const core = value.trim().split('-')[0];
    if (core === '') return [0];
    return core.split('.').map((piece) => {
      const matched = /^\d+/.exec(piece.trim());
      return matched === null ? 0 : Number(matched[0]);
    });
  }

  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    if (leftValue > rightValue) return 1;
    if (leftValue < rightValue) return -1;
  }
  return 0;
}

/**
 * 查询 npm registry 上的最新版并与本机版本比较。
 *
 * @param {{
 *   current?: string,
 *   force?: boolean,
 *   timeoutMs?: number,
 *   cacheMs?: number,
 *   fetchImpl?: Function,
 * }} [options] 查询选项：
 *   - `current`：已探测到的本机版本，缺省调用 {@link detectClaude}；
 *   - `force`：true 时跳过内存缓存；
 *   - `timeoutMs`：单次请求超时，缺省 8000；
 *   - `cacheMs`：缓存时长，缺省 6 小时；
 *   - `fetchImpl`：测试注入的 fetch 实现，缺省 `globalThis.fetch`。
 * @returns {Promise<{ current: string, latest: string, hasUpdate: boolean, checkedAt: number, source: string, error: string }>}
 *   查询结果；失败不抛错，`latest` 为空串、`error` 为中文原因。
 */
export async function checkLatestVersion(options = {}) {
  const settings = options ?? {};
  const rawCurrent = typeof settings.current === 'string' ? settings.current : detectClaude().version;
  const current = typeof rawCurrent === 'string' ? rawCurrent.trim() : '';
  const force = settings.force === true;
  const cacheMs = Number.isFinite(Number(settings.cacheMs)) && Number(settings.cacheMs) >= 0
    ? Number(settings.cacheMs)
    : DEFAULT_CACHE_MS;
  const timeoutMs = Number.isFinite(Number(settings.timeoutMs)) && Number(settings.timeoutMs) > 0
    ? Number(settings.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const now = Date.now();

  /**
   * 构造失败结果（不缓存，下一次仍会重试）。
   * @param {string} error 中文原因。
   * @returns {{ current: string, latest: string, hasUpdate: boolean, checkedAt: number, source: string, error: string }} 结果。
   */
  function failure(error) {
    return { current, latest: '', hasUpdate: false, checkedAt: Date.now(), source: 'npm', error };
  }

  if (force !== true && cache !== null && now - cache.checkedAt >= 0 && now - cache.checkedAt < cacheMs) {
    // 缓存只存 registry 的 latest；hasUpdate 每次按当前版本重算，避免换机器/换 CLI 后误判。
    return {
      current,
      latest: cache.latest,
      hasUpdate: current !== '' && compareVersions(cache.latest, current) > 0,
      checkedAt: cache.checkedAt,
      source: 'npm',
      error: '',
    };
  }

  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return failure('当前运行环境不支持 fetch，无法查询 npm 最新版本');

  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const init = { headers: { accept: 'application/json' } };
  if (signal !== undefined) init.signal = signal;

  let response;
  try {
    response = await fetchImpl(LATEST_URL, init);
  } catch (error) {
    const timedOut = error !== null && typeof error === 'object' && error.name === 'TimeoutError';
    return failure(
      timedOut
        ? '查询 npm 最新版本超时（' + String(timeoutMs) + 'ms）'
        : '查询 npm 最新版本失败：' + messageOf(error),
    );
  }

  if (response === null || typeof response !== 'object' || response.ok !== true) {
    const status = response !== null && typeof response === 'object' ? response.status : undefined;
    return failure('npm registry 返回异常状态（HTTP ' + String(status ?? '未知') + '）');
  }

  let body;
  try {
    body = await response.json();
  } catch (error) {
    return failure('npm registry 返回内容不是合法 JSON：' + messageOf(error));
  }
  const latest = body !== null && typeof body === 'object' && typeof body.version === 'string'
    ? body.version.trim()
    : '';
  if (latest === '') return failure('npm registry 返回内容缺少版本号');

  const checkedAt = Date.now();
  cache = { latest, checkedAt };
  return {
    current,
    latest,
    hasUpdate: current !== '' && compareVersions(latest, current) > 0,
    checkedAt,
    source: 'npm',
    error: '',
  };
}
// @AI-End Vr3kM 20261118 Claude Code
