// @AI-Begin Bq7Rm 20261203 Claude Code
/**
 * 插件配置编辑（设置页的服务端支撑）。
 *
 * 职责：
 * 1. `normalizePatch` 校验设置页提交的部分配置，失败抛带 `statusCode` 的中文错误；
 * 2. `createConfigManager` 通过 Host 的 `configEditor.edit(entry, () => next)` 落盘，
 *    回调返回「当前完整配置 + 本次补丁」，符合 configEditor 对完整 raw config 的要求。
 *
 * 宿主没有 `configEditor` 时 `canSave` 为 false：读取仍可用，保存抛出 409 中文错误。
 *
 * @module dsh-claude-cli/lib/config-edit
 */

import { DEFAULT_CONFIG } from './jobs.js';
import { isPlainObject, messageOf } from './text.js';
// @AI-End Bq7Rm 20261203 Claude Code

// @AI-Begin Cv3Lp 20261203 Claude Code
/** 配置键固定顺序（与 cordis.patch.yml 的注释保持同一份清单）。 */
export const CONFIG_KEYS = Object.freeze([
  'claudePath',
  'model',
  'effort',
  'permissionMode',
  'permissionPrompts',
  'permissionRelay',
  'allowedTools',
  'disallowedTools',
  'appendSystemPrompt',
  'maxBudgetUsd',
  'timeoutMs',
  'warnTimeoutMs',
  'warnIntervalMs',
  'includePartialMessages',
  'maxJobs',
  'eventLimit',
  'pollMs',
  // @AI-Begin Xk11kK 20261217 Claude Code
  'trustedAddresses',
  // @AI-End Xk11kK 20261217 Claude Code
]);

/** `effort` 允许值（空串表示用 CLI 默认）。 */
const EFFORT_VALUES = Object.freeze(['', 'low', 'medium', 'high', 'xhigh', 'max']);

/** `permissionMode` 允许值。 */
const PERMISSION_MODE_VALUES = Object.freeze([
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
]);

/** `permissionPrompts` 允许值。 */
const PERMISSION_PROMPT_VALUES = Object.freeze(['none', 'host']);

/** 工具清单字段（string[]）。 */
const TOOL_KEYS = Object.freeze(['allowedTools', 'disallowedTools']);
// @AI-End Cv3Lp 20261203 Claude Code

// @AI-Begin Dq8Tn 20261203 Claude Code
/**
 * 配置补丁错误：`statusCode` 供路由直接映射 HTTP 状态，`message` 为中文原因。
 */
export class ConfigPatchError extends Error {
  /**
   * @param {string} message 中文原因。
   * @param {number} [statusCode=400] HTTP 状态码。
   */
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ConfigPatchError';
    this.statusCode = statusCode;
  }
}
// @AI-End Dq8Tn 20261203 Claude Code

// @AI-Begin Er4Wm 20261203 Claude Code
/**
 * 校验并归一化单个配置项。
 * @param {string} key 配置键。
 * @param {unknown} raw 原始值。
 * @returns {unknown} 归一化后的值。
 */
function normalizeValue(key, raw) {
  if (key === 'claudePath' || key === 'model' || key === 'appendSystemPrompt') {
    const limit = key === 'claudePath' ? 1024 : key === 'model' ? 200 : 20000;
    if (typeof raw !== 'string' || raw.length > limit) {
      throw new ConfigPatchError(key + ' 必须是字符串');
    }
    return raw;
  }
  if (key === 'effort') {
    if (typeof raw !== 'string' || !EFFORT_VALUES.includes(raw)) {
      throw new ConfigPatchError('effort 只能是 low/medium/high/xhigh/max（留空用 CLI 默认）');
    }
    return raw;
  }
  if (key === 'permissionMode') {
    if (typeof raw !== 'string' || !PERMISSION_MODE_VALUES.includes(raw)) {
      throw new ConfigPatchError('permissionMode 取值不合法');
    }
    return raw;
  }
  if (key === 'permissionPrompts') {
    if (typeof raw !== 'string' || !PERMISSION_PROMPT_VALUES.includes(raw)) {
      throw new ConfigPatchError('permissionPrompts 只能是 host 或 none');
    }
    return raw;
  }
  if (key === 'permissionRelay' || key === 'includePartialMessages') {
    if (typeof raw !== 'boolean') {
      throw new ConfigPatchError(key + ' 必须是布尔值');
    }
    return raw;
  }
  if (TOOL_KEYS.includes(key)) {
    const message = key + ' 必须是字符串数组，且不能包含空项';
    if (!Array.isArray(raw) || raw.length > 200) {
      throw new ConfigPatchError(message);
    }
    const values = [];
    for (const item of raw) {
      if (typeof item !== 'string') throw new ConfigPatchError(message);
      const value = item.trim();
      if (value === '' || value.length > 200) throw new ConfigPatchError(message);
      values.push(value);
    }
    return values;
  }
  // @AI-Begin Xk12lL 20261217 Claude Code
  if (key === 'trustedAddresses') {
    const message = 'trustedAddresses 必须是字符串数组，且不能包含空项';
    if (!Array.isArray(raw) || raw.length > 200) {
      throw new ConfigPatchError(message);
    }
    const values = [];
    for (const item of raw) {
      if (typeof item !== 'string') throw new ConfigPatchError(message);
      const value = item.trim();
      if (value === '' || value.length > 200) throw new ConfigPatchError(message);
      values.push(value);
    }
    return values;
  }
  // @AI-End Xk12lL 20261217 Claude Code
  if (key === 'maxJobs') {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 1000) {
      throw new ConfigPatchError('maxJobs 必须是 1..1000 的整数');
    }
    return raw;
  }
  if (key === 'eventLimit') {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 100000) {
      throw new ConfigPatchError('eventLimit 必须是 1..100000 的整数');
    }
    return raw;
  }
  if (key === 'pollMs') {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 200 || raw > 60000) {
      throw new ConfigPatchError('pollMs 必须是 200..60000 的整数');
    }
    return raw;
  }
  if (key === 'maxBudgetUsd') {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      throw new ConfigPatchError('maxBudgetUsd 必须是 ≥0 的数字');
    }
    return raw;
  }
  // timeoutMs / warnTimeoutMs / warnIntervalMs：非负整数
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new ConfigPatchError(key + ' 必须是 ≥0 的整数');
  }
  return raw;
}

/**
 * 校验 POST body 里的部分配置，返回只包含已提交键的归一化补丁。
 *
 * @param {unknown} input 部分配置对象。
 * @returns {Record<string, unknown>} 归一化后的补丁。
 */
export function normalizePatch(input) {
  if (!isPlainObject(input)) {
    throw new ConfigPatchError('配置补丁必须是 JSON 对象');
  }
  const unknown = Object.keys(input).filter((key) => !CONFIG_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new ConfigPatchError('不支持的配置项：' + unknown.join('、'));
  }
  const patch = {};
  for (const key of CONFIG_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    patch[key] = normalizeValue(key, input[key]);
  }
  return patch;
}
// @AI-End Er4Wm 20261203 Claude Code

// @AI-Begin Fn5Xs 20261203 Claude Code
/**
 * 按固定键顺序复制完整配置并克隆数组。
 * @param {unknown} source 配置来源。
 * @returns {Record<string, unknown>} 新配置对象。
 */
function cloneConfig(source) {
  const merged = isPlainObject(source) ? source : {};
  const copy = {};
  for (const key of CONFIG_KEYS) {
    const value = merged[key] === undefined ? DEFAULT_CONFIG[key] : merged[key];
    copy[key] = Array.isArray(value) ? value.slice() : value;
  }
  return copy;
}

/**
 * 深拷贝 {@link DEFAULT_CONFIG}（键顺序固定，数组独立）。
 * @returns {Record<string, unknown>} 默认配置副本。
 */
function cloneDefaults() {
  return cloneConfig(DEFAULT_CONFIG);
}
// @AI-End Fn5Xs 20261203 Claude Code

// @AI-Begin Gp7Yt 20261203 Claude Code
// @AI-Begin Ng8Rt 20261217 Claude Code
/**
 * 创建配置管理器：读取当前配置，并通过 Host 的 `configEditor` 保存补丁。
 *
 * `canSave` 在每次读取或保存时实时解析：`ctx.fiber.entry` 是对象且 `ctx.get('configEditor')` 可用时为 true，
 * 不缓存创建时的状态；即使 configEditor 服务晚于本插件激活，也能正常保存。
 * 解析过程任何异常都降级为 `canSave=false` 并 `logger.warn`，不影响插件启动。
 *
 * @param {{ ctx?: object, currentConfig?: object, logger?: object | null }} [options] 依赖。
 * @returns {{ canSave: boolean, describe: () => { canSave: boolean, config: Record<string, unknown>, defaults: Record<string, unknown> }, save: (patch: unknown) => Promise<{ ok: true, config: Record<string, unknown> }> }} 配置管理器。
 */
// @AI-End Ng8Rt 20261217 Claude Code
export function createConfigManager({ ctx, currentConfig, logger } = {}) {
  let current = cloneConfig(currentConfig);

  // @AI-Begin Hq7Zp 20261217 Claude Code
  /** 实时解析当前 entry 与 configEditor；不可用时返回 null（服务可能晚于本插件激活）。 */
  function resolveTarget() {
    try {
      const fiberEntry = ctx?.fiber?.entry;
      if (typeof fiberEntry !== 'object' || fiberEntry === null) return null;
      const service = typeof ctx?.get === 'function' ? ctx.get('configEditor') : null;
      if (service === null || service === undefined || typeof service.edit !== 'function') return null;
      return { entry: fiberEntry, editor: service };
    } catch (error) {
      if (logger !== null && typeof logger?.warn === 'function') {
        try {
          logger.warn('[dsh-claude-cli] 读取 configEditor 失败，配置页降级为只读：' + messageOf(error));
        } catch {
          // logger 自身异常忽略
        }
      }
      return null;
    }
  }
  // @AI-End Hq7Zp 20261217 Claude Code

  /**
   * 返回当前生效配置与默认配置的副本。
   * @returns {{ canSave: boolean, config: Record<string, unknown>, defaults: Record<string, unknown> }} 配置描述。
   */
  function describe() {
    // @AI-Begin Jr4Nm 20261217 Claude Code
    const target = resolveTarget();
    return { canSave: target !== null, config: cloneConfig(current), defaults: cloneDefaults() };
    // @AI-End Jr4Nm 20261217 Claude Code
  }

  /**
   * 校验并保存补丁；成功后更新内存副本。
   *
   * @param {unknown} patch 部分配置对象。
   * @returns {Promise<{ ok: true, config: Record<string, unknown> }>} 保存后的完整配置。
   */
  async function save(patch) {
    // @AI-Begin Ks9Wc 20261217 Claude Code
    const target = resolveTarget();
    if (target === null) {
      throw new ConfigPatchError(
        '当前 profile 不支持保存插件配置（缺少 configEditor），请手工编辑 cordis.patch.yml',
        409,
      );
    }
    // @AI-End Ks9Wc 20261217 Claude Code
    const normalized = normalizePatch(patch);
    const next = { ...cloneConfig(current), ...normalized };
    try {
      // @AI-Begin Ld2Vx 20261217 Claude Code
      await target.editor.edit(target.entry, () => cloneConfig(next));
      // @AI-End Ld2Vx 20261217 Claude Code
    } catch (error) {
      throw new ConfigPatchError(messageOf(error), 500);
    }
    current = cloneConfig(next);
    return { ok: true, config: cloneConfig(current) };
  }

  // @AI-Begin Mf5Qa 20261217 Claude Code
  return { get canSave() { return resolveTarget() !== null; }, describe, save };
  // @AI-End Mf5Qa 20261217 Claude Code
}
// @AI-End Gp7Yt 20261203 Claude Code
