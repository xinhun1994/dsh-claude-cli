// @AI-Begin J1bK4 20261113 DSH
/**
 * 任务注册表：配置归一化、argv 拼装、子进程生命周期、事件环形缓冲。
 *
 * 设计要点（CONTRACT §3/§4/§7）：
 * - 每个任务一条 record，对外只暴露 §3 的 18 个字段（`publicJob`），内部字段（events/baseSeq/child…）不下发；
 * - 事件 seq 每任务从 1 单调递增，环形缓冲超出 `eventLimit` 丢最旧并推进 `baseSeq`（供 `/state` 判 `truncated`）；
 * - 子进程 `close` 后按「被取消 / 超时 / 有 result 事件 / exitCode」推导终态，并写死 `finishedAt`/`exitCode`/`error`；
 * - 所有失败都落成 `error` 事件 + `status='failed'`，不做静默吞错。
 *
 * @module dsh-claude-cli/lib/jobs
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
// @AI-Begin Nq7Wd 20261116 Claude Code
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
// @AI-End Nq7Wd 20261116 Claude Code
import path from 'node:path';

import { detectClaude } from './cli.js';
// @AI-Begin Xk7gG 20261217 Claude Code
import { isValidAddressRule, normalizeAddress } from './net.js';
// @AI-End Xk7gG 20261217 Claude Code
import { createEventTranslator, createLineParser, DEFAULT_MAX_LINE_CHARS } from './parse.js';
import { formatDuration, isPlainObject, messageOf, oneLine, sameSessionId, truncate } from './text.js';
// @AI-End J1bK4 20261113 DSH

// @AI-Begin J2cL5 20261113 DSH
/** 插件默认配置（与 cordis.patch.yml 的注释默认值保持一致）。 */
export const DEFAULT_CONFIG = Object.freeze({
  claudePath: '',
  model: '',
  effort: '',
  // @AI-Begin Bp7K2 20261116 Claude Code
  permissionMode: 'bypassPermissions',
  // @AI-End Bp7K2 20261116 Claude Code
  permissionPrompts: 'none',
  // @AI-Begin Rk3Pz 20261116 Claude Code
  // 开启后改用 --permission-prompts host + --permission-prompt-tool，由主任务审批
  permissionRelay: false,
  // @AI-End Rk3Pz 20261116 Claude Code
  allowedTools: [],
  disallowedTools: [],
  appendSystemPrompt: '',
  maxBudgetUsd: 0,
  // @AI-Begin Tf7Qm 20261203 Claude Code
  // 0 = 不限制超时：不创建任何超时定时器（默认不限制，避免长任务被墙钟硬超时误杀）
  timeoutMs: 0,
  // @AI-End Tf7Qm 20261203 Claude Code
  warnTimeoutMs: 300000,
  warnIntervalMs: 120000,
  includePartialMessages: false,
  maxJobs: 30,
  eventLimit: 5000,
  pollMs: 900,
  // @AI-Begin Xk8hH 20261217 Claude Code
  // 面板路由额外放行的来源地址 / IPv4 CIDR；空数组保持「只认本机回环」的默认安全边界。
  trustedAddresses: [],
  // @AI-End Xk8hH 20261217 Claude Code
});

/** `effort` 允许值（空串表示用 CLI 默认）。 */
const EFFORT_VALUES = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', '']);

/** `permissionMode` 允许值。 */
const PERMISSION_MODE_VALUES = Object.freeze([
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
]);

// @AI-Begin Hk6Rp 20261214 Claude Code
/** 会话未显式选择权限模式时使用的默认值。 */
const DEFAULT_SESSION_PERMISSION_MODE = 'auto';

/** 走审批面的权限模式：这些模式把审批出口交给中继 MCP。 */
const SESSION_APPROVAL_MODES = Object.freeze(['acceptEdits', 'auto', 'manual']);
// @AI-End Hk6Rp 20261214 Claude Code

/** `permissionPrompts` 允许值。 */
const PERMISSION_PROMPT_VALUES = Object.freeze(['host', 'none']);

/** 已结束（不可再取消）的状态集合。 */
const FINISHED_STATUSES = Object.freeze(['completed', 'failed', 'killed', 'timeout']);

// @AI-Begin Uc3Xn 20261203 Claude Code
/** 任务未完成（timeout / killed）时回传的已产生助手文本上限（字符），避免内存膨胀。 */
const MAX_PARTIAL_TEXT_CHARS = 20000;
// @AI-End Uc3Xn 20261203 Claude Code

/**
 * 生成告警函数：logger 缺失或 logger.warn 抛错都不能影响主流程。
 * @param {object | null} logger cordis logger。
 * @returns {(message: string) => void} 告警函数。
 */
function createWarner(logger) {
  return (message) => {
    if (logger === null || typeof logger.warn !== 'function') return;
    try {
      logger.warn('[dsh-claude-cli] ' + message);
    } catch {
      // logger 自身异常忽略，保持「配置非法不致命」
    }
  };
}

/**
 * 读取字符串配置（非法类型回落默认并告警）。
 * @param {object} source 原始配置。
 * @param {string} key 键名。
 * @param {string} fallback 默认值。
 * @param {(message: string) => void} warn 告警函数。
 * @param {readonly string[]} [allowed] 允许值；不传表示任意字符串。
 * @returns {string} 归一化结果。
 */
function pickString(source, key, fallback, warn, allowed) {
  const raw = source[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') {
    warn(`配置 ${key} 应为字符串，已回落到默认值 ${JSON.stringify(fallback)}`);
    return fallback;
  }
  const value = raw.trim();
  if (Array.isArray(allowed) && !allowed.includes(value)) {
    warn(`配置 ${key} 的值 ${JSON.stringify(raw)} 非法，已回落到默认值 ${JSON.stringify(fallback)}`);
    return fallback;
  }
  return value;
}

/**
 * 读取数字配置（非负，非法回落默认并告警）。
 * @param {object} source 原始配置。
 * @param {string} key 键名。
 * @param {number} fallback 默认值。
 * @param {(message: string) => void} warn 告警函数。
 * @returns {number} 归一化结果。
 */
function pickNumber(source, key, fallback, warn) {
  const raw = source[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    warn(`配置 ${key} 应为非负数字，已回落到默认值 ${fallback}`);
    return fallback;
  }
  return value;
}

/**
 * 读取布尔配置（非法回落默认并告警）。
 * @param {object} source 原始配置。
 * @param {string} key 键名。
 * @param {boolean} fallback 默认值。
 * @param {(message: string) => void} warn 告警函数。
 * @returns {boolean} 归一化结果。
 */
function pickBoolean(source, key, fallback, warn) {
  const raw = source[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'boolean') {
    warn(`配置 ${key} 应为布尔值，已回落到默认值 ${fallback}`);
    return fallback;
  }
  return raw;
}

/**
 * 读取字符串数组配置（非法元素丢弃并告警）。
 * @param {object} source 原始配置。
 * @param {string} key 键名。
 * @param {string[]} fallback 默认值。
 * @param {(message: string) => void} warn 告警函数。
 * @returns {string[]} 新数组（不与配置共享引用）。
 */
function pickStringArray(source, key, fallback, warn) {
  const raw = source[key];
  if (raw === undefined || raw === null) return fallback.slice();
  if (!Array.isArray(raw)) {
    warn(`配置 ${key} 应为字符串数组，已回落到默认值`);
    return fallback.slice();
  }
  const values = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '') {
      warn(`配置 ${key} 含非法元素 ${JSON.stringify(item)}，已忽略`);
      continue;
    }
    values.push(item.trim());
  }
  return values;
}

// @AI-Begin Xk9iI 20261217 Claude Code
/**
 * 读取来源地址放行规则（`trustedAddresses`）：逐条校验，非法项丢弃并告警。
 * @param {object} source 原始配置。
 * @param {string} key 键名。
 * @param {string[]} fallback 默认值。
 * @param {(message: string) => void} warn 告警函数。
 * @returns {string[]} 合法规则数组（不与配置共享引用）。
 */
function pickAddressRules(source, key, fallback, warn) {
  const raw = source[key];
  if (raw === undefined || raw === null) return fallback.slice();
  if (!Array.isArray(raw)) {
    warn(`配置 ${key} 应为字符串数组，已回落到默认值`);
    return fallback.slice();
  }
  const values = [];
  for (const item of raw) {
    if (!isValidAddressRule(item)) {
      warn(`配置 ${key} 含非法地址规则 ${JSON.stringify(item)}，已忽略（支持精确地址与 IPv4 CIDR）`);
      continue;
    }
    values.push(normalizeAddress(item));
  }
  return values;
}
// @AI-End Xk9iI 20261217 Claude Code

/**
 * 归一化插件配置：非法值回落默认并 `logger.warn`，绝不抛错。
 *
 * @param {unknown} raw apply 收到的原始 config。
 * @param {object | null} logger cordis logger。
 * @returns {typeof DEFAULT_CONFIG} 归一化后的配置（新对象）。
 */
export function normalizeConfig(raw, logger = null) {
  const warn = createWarner(logger);
  const source = isPlainObject(raw) ? raw : {};
  if (!isPlainObject(raw) && raw !== undefined && raw !== null) {
    warn('插件 config 不是对象，已全部使用默认值');
  }
  const config = {
    claudePath: pickString(source, 'claudePath', DEFAULT_CONFIG.claudePath, warn),
    model: pickString(source, 'model', DEFAULT_CONFIG.model, warn),
    effort: pickString(source, 'effort', DEFAULT_CONFIG.effort, warn, EFFORT_VALUES),
    permissionMode: pickString(
      source,
      'permissionMode',
      DEFAULT_CONFIG.permissionMode,
      warn,
      PERMISSION_MODE_VALUES,
    ),
    permissionPrompts: pickString(
      source,
      'permissionPrompts',
      DEFAULT_CONFIG.permissionPrompts,
      warn,
      PERMISSION_PROMPT_VALUES,
    ),
    // @AI-Begin Ht8Vm 20261116 Claude Code
    permissionRelay: pickBoolean(source, 'permissionRelay', DEFAULT_CONFIG.permissionRelay, warn),
    // @AI-End Ht8Vm 20261116 Claude Code
    allowedTools: pickStringArray(source, 'allowedTools', DEFAULT_CONFIG.allowedTools, warn),
    disallowedTools: pickStringArray(source, 'disallowedTools', DEFAULT_CONFIG.disallowedTools, warn),
    appendSystemPrompt: pickString(source, 'appendSystemPrompt', DEFAULT_CONFIG.appendSystemPrompt, warn),
    maxBudgetUsd: pickNumber(source, 'maxBudgetUsd', DEFAULT_CONFIG.maxBudgetUsd, warn),
    timeoutMs: pickNumber(source, 'timeoutMs', DEFAULT_CONFIG.timeoutMs, warn),
    warnTimeoutMs: pickNumber(source, 'warnTimeoutMs', DEFAULT_CONFIG.warnTimeoutMs, warn),
    warnIntervalMs: pickNumber(source, 'warnIntervalMs', DEFAULT_CONFIG.warnIntervalMs, warn),
    includePartialMessages: pickBoolean(
      source,
      'includePartialMessages',
      DEFAULT_CONFIG.includePartialMessages,
      warn,
    ),
    maxJobs: Math.max(1, Math.floor(pickNumber(source, 'maxJobs', DEFAULT_CONFIG.maxJobs, warn) || 1)),
    eventLimit: Math.max(
      1,
      Math.floor(pickNumber(source, 'eventLimit', DEFAULT_CONFIG.eventLimit, warn) || 1),
    ),
    pollMs: Math.max(200, Math.floor(pickNumber(source, 'pollMs', DEFAULT_CONFIG.pollMs, warn) || DEFAULT_CONFIG.pollMs)),
    // @AI-Begin Xk10jJ 20261217 Claude Code
    trustedAddresses: pickAddressRules(source, 'trustedAddresses', DEFAULT_CONFIG.trustedAddresses, warn),
    // @AI-End Xk10jJ 20261217 Claude Code
  };
  return config;
}

/**
 * 抽取 `/health` 需要的配置子集（CONTRACT §5.1，字段顺序固定）。
 * @param {typeof DEFAULT_CONFIG} config 归一化配置。
 * @returns {{ model: string, effort: string, permissionMode: string, permissionPrompts: string, permissionRelay: boolean, timeoutMs: number, warnTimeoutMs: number, warnIntervalMs: number, includePartialMessages: boolean, pollMs: number }}
 *   可下发配置。
 */
export function publicConfig(config) {
  const source = isPlainObject(config) ? config : DEFAULT_CONFIG;
  return {
    model: source.model ?? DEFAULT_CONFIG.model,
    effort: source.effort ?? DEFAULT_CONFIG.effort,
    permissionMode: source.permissionMode ?? DEFAULT_CONFIG.permissionMode,
    permissionPrompts: source.permissionPrompts ?? DEFAULT_CONFIG.permissionPrompts,
    // @AI-Begin Fc5Xr 20261116 Claude Code
    permissionRelay: source.permissionRelay ?? DEFAULT_CONFIG.permissionRelay,
    // @AI-End Fc5Xr 20261116 Claude Code
    timeoutMs: source.timeoutMs ?? DEFAULT_CONFIG.timeoutMs,
    warnTimeoutMs: source.warnTimeoutMs ?? DEFAULT_CONFIG.warnTimeoutMs,
    warnIntervalMs: source.warnIntervalMs ?? DEFAULT_CONFIG.warnIntervalMs,
    includePartialMessages: source.includePartialMessages ?? DEFAULT_CONFIG.includePartialMessages,
    pollMs: source.pollMs ?? DEFAULT_CONFIG.pollMs,
  };
}
// @AI-End J2cL5 20261113 DSH

// @AI-Begin J3dM6 20261113 DSH
/**
 * 拼装 claude 命令行参数（不含可执行文件本身）。
 *
 * 放在 jobs.js：只有真正 spawn 的地方需要它，tool/routes 都不必知道参数长什么样，
 * 避免「参数拼装」与「进程调度」分散在两个文件里对不上。
 *
 * `cwd` 一律用 spawn 的 `cwd` 选项表达，**不使用** `--add-dir`。
 *
 * @param {{
 *   task: string,
 *   model?: string,
 *   effort?: string,
 *   permissionMode?: string,
 *   permissionPrompts?: string,
 *   permissionRelay?: boolean,
 *   mcpConfigPath?: string,
 *   allowedTools?: string[],
 *   disallowedTools?: string[],
 *   appendSystemPrompt?: string,
 *   maxBudgetUsd?: number,
 *   includePartialMessages?: boolean,
 *   resume?: string,
 * }} input 已与默认值合并后的入参。
 * @returns {string[]} argv 数组（直接交给 spawn，不经 shell）。
 */
export function buildClaudeArgv(input = {}) {
  const args = isPlainObject(input) ? input : {};
  const argv = ['-p', String(args.task ?? ''), '--output-format', 'stream-json', '--verbose'];

  const model = typeof args.model === 'string' ? args.model.trim() : '';
  if (model !== '') argv.push('--model', model);

  const effort = typeof args.effort === 'string' ? args.effort.trim() : '';
  if (effort !== '') argv.push('--effort', effort);

  const permissionMode = typeof args.permissionMode === 'string' ? args.permissionMode.trim() : '';
  if (permissionMode !== '') argv.push('--permission-mode', permissionMode);

  // @AI-Begin Vd9Kq 20261116 Claude Code
  const permissionPrompts = typeof args.permissionPrompts === 'string' ? args.permissionPrompts.trim() : '';
  const permissionRelay = args.permissionRelay === true;
  const mcpConfigPath = typeof args.mcpConfigPath === 'string' ? args.mcpConfigPath.trim() : '';
  if (permissionRelay) {
    // 中继模式下审批交给 MCP 工具，忽略 permissionPrompts 的配置值
    argv.push('--permission-prompts', 'host');
    argv.push('--permission-prompt-tool', 'mcp__dsh_perm__approve');
    if (mcpConfigPath !== '') argv.push('--mcp-config', mcpConfigPath);
  } else if (permissionPrompts !== '') {
    argv.push('--permission-prompts', permissionPrompts);
  }
  // @AI-End Vd9Kq 20261116 Claude Code

  const allowedTools = Array.isArray(args.allowedTools)
    ? args.allowedTools.filter((item) => typeof item === 'string' && item.trim() !== '')
    : [];
  if (allowedTools.length > 0) argv.push('--allowedTools', allowedTools.join(','));

  const disallowedTools = Array.isArray(args.disallowedTools)
    ? args.disallowedTools.filter((item) => typeof item === 'string' && item.trim() !== '')
    : [];
  if (disallowedTools.length > 0) argv.push('--disallowedTools', disallowedTools.join(','));

  const appendSystemPrompt = typeof args.appendSystemPrompt === 'string' ? args.appendSystemPrompt.trim() : '';
  if (appendSystemPrompt !== '') argv.push('--append-system-prompt', appendSystemPrompt);

  const maxBudgetUsd = Number(args.maxBudgetUsd);
  if (Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0) {
    argv.push('--max-budget-usd', String(maxBudgetUsd));
  }

  if (args.includePartialMessages === true) argv.push('--include-partial-messages');

  const resume = typeof args.resume === 'string' ? args.resume.trim() : '';
  if (resume === 'latest') {
    argv.push('--continue');
  } else if (resume !== '') {
    argv.push('--resume', resume);
  }

  return argv;
}
// @AI-End J3dM6 20261113 DSH

// @AI-Begin Bg2Ls 20261116 Claude Code
/** 权限中继 MCP server 脚本的绝对路径（随包提供，零第三方依赖）。 */
const PERM_SERVER_PATH = fileURLToPath(new URL('./perm-server.mjs', import.meta.url));

// @AI-Begin E2q6U 20261119 Claude Code
/** 中继审批的默认等待上限（毫秒）：请求文件缺少合法 timeoutMs 时使用。 */
const RELAY_DEFAULT_TIMEOUT_MS = 600000;
/** 过期判定的宽限（毫秒）：稍晚于本侧超时才自动拒绝，避免两侧同时超时。 */
const RELAY_EXPIRE_GRACE_MS = 500;
// @AI-End E2q6U 20261119 Claude Code

/**
 * 计算任务的文件队列目录：`<os.tmpdir()>/dsh-cccli-relay/<jobId>`。
 * @param {string} jobId 任务 id。
 * @returns {string} 绝对路径。
 */
export function relayDirFor(jobId) {
  return path.join(os.tmpdir(), 'dsh-cccli-relay', String(jobId ?? ''));
}

/**
 * 构造 `--mcp-config` 的内容：stdin MCP server 与中继目录环境变量。
 * @param {{ jobId?: string, scriptPath?: string, relayDir?: string }} [input] 任务 id、脚本路径与目录覆盖。
 * @returns {{ mcpServers: { dsh_perm: { command: string, args: string[], env: { CCCLI_RELAY_DIR: string } } } }} mcp 配置对象。
 */
export function buildRelayMcpConfig(input = {}) {
  const args = isPlainObject(input) ? input : {};
  const jobId = typeof args.jobId === 'string' ? args.jobId : '';
  const scriptPath = typeof args.scriptPath === 'string' && args.scriptPath !== ''
    ? args.scriptPath
    : PERM_SERVER_PATH;
  const relayDir = typeof args.relayDir === 'string' && args.relayDir !== ''
    ? args.relayDir
    : relayDirFor(jobId);
  return {
    mcpServers: {
      dsh_perm: {
        command: process.execPath,
        args: [scriptPath],
        env: { CCCLI_RELAY_DIR: relayDir },
      },
    },
  };
}
// @AI-End Bg2Ls 20261116 Claude Code

// @AI-Begin J4eN7 20261113 DSH
/**
 * 生成本次调用的任务 id（`job_` + 8 位十六进制）。
 * @returns {string} 任务 id。
 */
function createJobId() {
  let suffix = '';
  while (suffix.length < 8) suffix += Math.floor(Math.random() * 16).toString(16);
  return 'job_' + suffix;
}

/**
 * 判断任务是否已结束。
 * @param {{ status?: string }} record 任务记录。
 * @returns {boolean} 已结束返回 true。
 */
function isFinished(record) {
  return FINISHED_STATUSES.includes(record?.status);
}

/**
 * 创建任务注册表。
 *
 * @param {{ config?: unknown, logger?: object | null, spawnImpl?: Function }} [options]
 *   插件配置、logger，以及测试用的 spawn 注入点（生产路径不传）。
 * @returns {{
 *   config: typeof DEFAULT_CONFIG,
 *   startJob: (request: object) => { job: object, done: Promise<object> },
 *   cancelJob: (jobId: string) => { ok: boolean, cancelled?: boolean, status?: string, reason?: string },
 *   resolvePermission: (jobId: string, requestId: string | undefined, decision: string | object, message?: string) => { ok: boolean, requestId?: string, error?: string },
 *   // @AI-Begin Qw4Zb 20261214 Claude Code
 *   sessionPermissionMode: (sessionId?: string) => string,
 *   setSessionPermissionMode: (sessionId: string, mode: string) => { ok: boolean, sessionId: string, permissionMode: string, error?: string },
 *   // @AI-End Qw4Zb 20261214 Claude Code
 *   getJob: (jobId: string) => object | null,
 *   listJobs: (limit?: number) => object[],
 *   latestJobFor: (sessionId?: string) => object | null,
 *   jobEvents: (record: object, after?: number, limit?: number) => { events: object[], next: number, truncated: boolean },
 *   publicJob: (record: object | null) => object | null,
 *   stats: () => { total: number, running: number },
 *   shutdown: () => void,
 * }} 注册表；所有方法同步、不抛错。
 */
export function createJobRegistry(options = {}) {
  const logger = isPlainObject(options) ? options.logger ?? null : null;
  const warn = createWarner(logger);
  const config = normalizeConfig(isPlainObject(options) ? options.config : undefined, logger);

  // @AI-Begin J9mT3 20261113 DSH
  // 测试注入点：允许替换 spawn 以便用假子进程覆盖生命周期分支；生产路径不传，行为不变。
  const spawnChild = isPlainObject(options) && typeof options.spawnImpl === 'function'
    ? options.spawnImpl
    : spawn;
  // @AI-End J9mT3 20261113 DSH

  /** @type {Map<string, object>} 任务表：jobId → record。 */
  const jobs = new Map();

  // @AI-Begin Jv7Qa 20261214 Claude Code
  /** 会话级权限模式（内存态，进程内有效，不落盘）。 */
  const sessionPermissionModes = new Map();

  /**
   * 查询某 DSH 会话的权限模式；未设置或非法时回退默认值。
   * @param {string} sessionId DSH 会话 id。
   * @returns {string} 生效的权限模式。
   */
  function sessionPermissionMode(sessionId) {
    const key = typeof sessionId === 'string' ? sessionId.trim() : '';
    // @AI-Begin P3xR7 20261216 Claude Code
    const fallback = PERMISSION_MODE_VALUES.includes(config.permissionMode) ? config.permissionMode : DEFAULT_SESSION_PERMISSION_MODE;
    // @AI-End P3xR7 20261216 Claude Code
    // @AI-Begin Q5tW2 20261216 Claude Code
    if (key === '') return fallback;
    // @AI-End Q5tW2 20261216 Claude Code
    const mode = sessionPermissionModes.get(key);
    // @AI-Begin R8yM4 20261216 Claude Code
    return PERMISSION_MODE_VALUES.includes(mode) ? mode : fallback;
    // @AI-End R8yM4 20261216 Claude Code
  }

  /**
   * 设置某 DSH 会话的权限模式（只影响该会话之后新启动的任务）。
   * @param {string} sessionId DSH 会话 id。
   * @param {string} mode 权限模式。
   * @returns {{ ok: boolean, sessionId: string, permissionMode: string, error?: string }} 设置结果。
   */
  function setSessionPermissionMode(sessionId, mode) {
    const key = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (key === '') return { ok: false, sessionId: '', permissionMode: '', error: '缺少 sessionId' };
    if (typeof mode !== 'string' || !PERMISSION_MODE_VALUES.includes(mode)) {
      return { ok: false, sessionId: key, permissionMode: '', error: '权限模式不合法：' + String(mode) };
    }
    sessionPermissionModes.set(key, mode);
    return { ok: true, sessionId: key, permissionMode: mode };
  }
  // @AI-End Jv7Qa 20261214 Claude Code

  let closed = false;

  // @AI-Begin J9nU5 20261113 DSH
  // 单调递增的创建序号：同一毫秒内启动的任务靠它稳定排序（startedAt 相同不会颠倒）。
  let jobOrder = 0;
  // @AI-End J9nU5 20261113 DSH

  /**
   * 新任务记录（内部字段不对外，`publicJob` 只挑契约字段）。
   * @param {object} input 任务输入。
   * @returns {object} record。
   */
  function createRecord(input) {
    const startedAt = Date.now();
    const record = {
      // ——— 契约 §3 的公开字段 ———
      id: createJobId(),
      label: oneLine(input.task, 60),
      task: truncate(String(input.task ?? ''), 400),
      cwd: input.cwd,
      model: input.model,
      permissionMode: input.permissionMode,
      status: 'starting',
      claudeSessionId: '',
      startedAt,
      finishedAt: 0,
      exitCode: null,
      costUsd: 0,
      numTurns: 0,
      durationMs: 0,
      error: '',
      eventCount: 0,
      lastSeq: 0,
      hasResult: false,

      // ——— 内部字段（不下发） ———
      // @AI-Begin J9oV6 20261113 DSH
      order: (jobOrder += 1),
      // @AI-End J9oV6 20261113 DSH
      ownerSessionId: input.ownerSessionId,
      argv: [],
      events: [],
      baseSeq: 0,
      eventLimit: config.eventLimit,
      toolCounts: new Map(),
      resultText: '',
      // @AI-Begin Vh9Kd 20261203 Claude Code
      // 已产生的助手文本（超上限后不再追加），任务超时/取消时回传给调用方
      partialText: '',
      // @AI-End Vh9Kd 20261203 Claude Code
      resultSubtype: '',
      resultIsError: false,
      resultDurationApiMs: 0,
      cancelled: false,
      timedOut: false,
      settled: false,
      child: null,
      // @AI-Begin Ws4Jn 20261116 Claude Code
      relayDir: '',
      relayTimer: null,
      relaySeen: new Set(),
      relayWarned: new Set(),
      pendingPermissions: new Map(),
      // @AI-Begin F3r7V 20261119 Claude Code
      // 已决请求历史（requestId → {decision, at, expired}），用于区分「过期」「已决定」「从未见过」
      relayResolved: new Map(),
      // @AI-End F3r7V 20261119 Claude Code
      // @AI-End Ws4Jn 20261116 Claude Code
      timeoutTimer: null,
      // @AI-Begin Wp2Ls 20261203 Claude Code
      // 长时间提醒定时器：只推 notice，绝不终止任务
      warnTimer: null,
      // @AI-End Wp2Ls 20261203 Claude Code
      killTimer: null,
      onSettle: input.onSettle,
      resolveDone: () => {},
    };
    record.done = new Promise((resolve) => {
      record.resolveDone = resolve;
    });
    return record;
  }

  /**
   * 结束一个从未（或失败）启动的任务：写终态 + 事件 + 兑现 done。
   * @param {object} record 任务记录。
   * @param {string} status 终态。
   * @param {string} message 中文错误信息。
   * @returns {void}
   */
  function settleWithoutProcess(record, status, message) {
    if (record.settled) return;
    record.status = status;
    record.error = message;
    record.finishedAt = Date.now();
    record.durationMs = Math.max(0, record.finishedAt - record.startedAt);
    pushEvent(record, 'error', { message });
    pushEvent(record, 'status', { status: 'done', detail: message });
    finish(record, status);
  }

  /**
   * 兑现 done 并通知 onSettle（回调异常不得影响主流程）。
   * @param {object} record 任务记录。
   * @param {string} status 终态。
   * @returns {void}
   */
  function finish(record, status) {
    // @AI-Begin Zx8Nc 20261116 Claude Code
    cleanupRelay(record);
    // @AI-End Zx8Nc 20261116 Claude Code
    record.settled = true;
    record.status = status;
    clearRecordTimers(record);
    const summary = publicJob(record);
    try {
      record.resolveDone(summary);
    } catch {
      // Promise resolve 不会抛，防御性忽略
    }
    if (typeof record.onSettle === 'function') {
      try {
        record.onSettle(summary);
      } catch (error) {
        warn('onSettle 回调异常：' + messageOf(error));
      }
    }
  }

  /**
   * 启动一个任务：立即返回（不等待进程结束），`done` 在任务结束时兑现为 JobSummary。
   *
   * @param {{
   *   args: object,
   *   cwd?: string,
   *   ownerSessionId?: string,
   *   onSettle?: (summary: object) => void,
   * }} request 任务输入；`args` 应是已与配置默认值合并后的入参。
   * @returns {{ job: object, done: Promise<object> }} 任务记录与完成 Promise。
   */
  function startJob(request = {}) {
    const input = isPlainObject(request) ? request : {};
    const args = isPlainObject(input.args) ? input.args : {};
    const task = typeof args.task === 'string' ? args.task : '';
    if (task.trim() === '') throw new TypeError('task 不能为空');

    const cwd = typeof input.cwd === 'string' && input.cwd.trim() !== '' ? path.resolve(input.cwd) : process.cwd();
    // @AI-Begin Kp3Wd 20261214 Claude Code
    // 会话级权限模式：有会话上下文时以会话选择为准（缺省 auto），否则回退 config/args 的存量逻辑
    const ownerSessionId = typeof input.ownerSessionId === 'string' ? input.ownerSessionId.trim() : '';
    const hasSession = ownerSessionId !== '';
    const permissionMode = hasSession
      ? sessionPermissionMode(ownerSessionId)
      : (typeof args.permissionMode === 'string' && args.permissionMode !== ''
        ? args.permissionMode
        : config.permissionMode);
    // @AI-End Kp3Wd 20261214 Claude Code
    const model = typeof args.model === 'string' && args.model !== '' ? args.model : config.model;

    if (closed) throw new Error('插件已卸载，不再接受新任务');

    const record = createRecord({
      task,
      cwd,
      model,
      permissionMode,
      // @AI-Begin Lq8Nf 20261214 Claude Code
      ownerSessionId,
      // @AI-End Lq8Nf 20261214 Claude Code
      onSettle: input.onSettle,
    });

    jobs.set(record.id, record);
    pushEvent(record, 'status', { status: 'starting' });
    trimJobs();

    // cwd 不存在时 spawn 会抛 ENOENT，提前给出可读的中文错误。
    let isDirectory = false;
    try {
      isDirectory = statSync(record.cwd).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      settleWithoutProcess(record, 'failed', '工作目录不存在或不是目录：' + record.cwd);
      return { job: record, done: record.done };
    }

    const detection = detectClaude({ override: config.claudePath });
    if (detection.found !== true) {
      settleWithoutProcess(record, 'failed', detection.error || '未找到 claude 可执行文件');
      return { job: record, done: record.done };
    }

    const effectiveArgs = {
      ...args,
      task,
      model,
      permissionMode,
      disallowedTools: Array.isArray(args.disallowedTools) ? args.disallowedTools : config.disallowedTools,
      includePartialMessages: config.includePartialMessages,
      // @AI-Begin Mr6Ts 20261214 Claude Code
      // 有会话时审批面严格按模式表决定：只有需要审批的模式才把出口交给中继 MCP
      permissionPrompts: hasSession
        ? (SESSION_APPROVAL_MODES.includes(permissionMode) ? 'host' : 'none')
        : (typeof args.permissionPrompts === 'string' ? args.permissionPrompts : config.permissionPrompts),
      // @AI-End Mr6Ts 20261214 Claude Code
    };
    // @AI-Begin Yp6Tb 20261116 Claude Code
    // 工具入参优先；未显式给出时跟随插件配置。显式 false 可以覆盖插件配置的 true。
    // @AI-Begin Ns2Gh 20261214 Claude Code
    // 有会话时严格按模式表决定是否开中继；无会话保持原有的 args/config 合并逻辑
    const permissionRelay = hasSession
      ? SESSION_APPROVAL_MODES.includes(permissionMode)
      : (args.permissionRelay === true
        || (args.permissionRelay !== false && config.permissionRelay === true));
    // @AI-End Ns2Gh 20261214 Claude Code
    let relayDir = '';
    if (permissionRelay) {
      relayDir = relayDirFor(record.id);
      try {
        mkdirSync(relayDir, { recursive: true });
        // 先登记目录，后续写 mcp.json 失败也能由 cleanupRelay 统一删除
        record.relayDir = relayDir;
        const mcpConfigPath = path.join(relayDir, 'mcp.json');
        const mcpConfig = buildRelayMcpConfig({ jobId: record.id, scriptPath: PERM_SERVER_PATH, relayDir });
        writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
        effectiveArgs.permissionRelay = true;
        effectiveArgs.mcpConfigPath = mcpConfigPath;
      } catch (error) {
        settleWithoutProcess(record, 'failed', '无法准备权限中继通道：' + messageOf(error));
        return { job: record, done: record.done };
      }
    }
    // @AI-End Yp6Tb 20261116 Claude Code
    record.argv = buildClaudeArgv(effectiveArgs);

    let child;
    try {
      child = spawnChild(detection.path, record.argv, {
        cwd: record.cwd,
        // @AI-Begin Lm1Cx 20261116 Claude Code
        env: relayDir === '' ? { ...process.env } : { ...process.env, CCCLI_RELAY_DIR: relayDir },
        // @AI-End Lm1Cx 20261116 Claude Code
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      settleWithoutProcess(record, 'failed', '无法启动 Claude Code：' + messageOf(error));
      return { job: record, done: record.done };
    }
    record.child = child;

    attachProcess(record, child, effectiveArgs);
    // @AI-Begin Wr3Gd 20261116 Claude Code
    if (record.relayDir !== '') startRelayWatch(record);
    // @AI-End Wr3Gd 20261116 Claude Code
    return { job: record, done: record.done };
  }
  // @AI-End J4eN7 20261113 DSH

  // @AI-Begin J5fP8 20261113 DSH
  /**
   * 清掉任务的超时/兜底杀进程/长时间提醒定时器。
   * @param {object} record 任务记录。
   * @returns {void}
   */
  function clearRecordTimers(record) {
    if (record.timeoutTimer !== null) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = null;
    }
    if (record.killTimer !== null) {
      clearTimeout(record.killTimer);
      record.killTimer = null;
    }
    // @AI-Begin Xa6Ry 20261203 Claude Code
    if (record.warnTimer !== null) {
      clearTimeout(record.warnTimer);
      record.warnTimer = null;
    }
    // @AI-End Xa6Ry 20261203 Claude Code
  }

  /**
   * 终止子进程。Windows 上 `child.kill()` 可能杀不掉子孙进程，
   * 5s 后仍未退出则用 `taskkill /T /F` 兜底；兜底定时器 unref，绝不吊住事件循环。
   *
   * @param {object} record 任务记录。
   * @returns {void}
   */
  function killProcess(record) {
    const child = record.child;
    if (child === null) return;
    try {
      child.kill();
    } catch (error) {
      warn('结束子进程失败：' + messageOf(error));
    }
    if (process.platform !== 'win32' || !child.pid) return;
    if (record.killTimer !== null) return;
    const pid = child.pid;
    record.killTimer = setTimeout(() => {
      record.killTimer = null;
      if (record.settled) return;
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', (error) => warn('taskkill 兜底失败：' + messageOf(error)));
        killer.unref();
      } catch (error) {
        warn('taskkill 兜底失败：' + messageOf(error));
      }
    }, 5000);
    if (typeof record.killTimer.unref === 'function') record.killTimer.unref();
  }

  /**
   * 接上子进程的 stdio 与生命周期事件。
   * @param {object} record 任务记录。
   * @param {import('node:child_process').ChildProcess} child 子进程。
   * @param {object} effectiveArgs 已合并的入参。
   * @returns {void}
   */
  function attachProcess(record, child, effectiveArgs) {
    const translator = createEventTranslator({
      emit: (type, payload) => pushEvent(record, type, payload),
    });

    const stdoutParser = createLineParser((line) => translator.handleLine(line), {
      maxLineChars: DEFAULT_MAX_LINE_CHARS,
      onOverflow: (dropped) => {
        pushEvent(record, 'notice', {
          level: 'warn',
          text: 'Claude Code 输出单行过长已丢弃：' + oneLine(dropped, 120),
        });
      },
    });

    const stderrParser = createLineParser((line) => {
      pushEvent(record, 'log', { stream: 'stderr', text: truncate(line, 4000) });
    });

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => stdoutParser.push(chunk));
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => stderrParser.push(chunk));
    }

    child.on('spawn', () => {
      record.status = 'running';
      pushEvent(record, 'status', { status: 'running' });
    });

    child.on('error', (error) => {
      // spawn 失败（ENOENT/EACCES 等）走这里；没有 pid 时 close 不一定来，直接收敛。
      record.error = '无法启动 Claude Code：' + messageOf(error);
      pushEvent(record, 'error', { message: record.error });
      if (!child.pid) {
        record.status = 'failed';
        record.finishedAt = Date.now();
        record.durationMs = Math.max(0, record.finishedAt - record.startedAt);
        pushEvent(record, 'status', { status: 'done', detail: record.error });
        finish(record, 'failed');
      }
    });

    child.on('exit', (code, signal) => {
      pushEvent(record, 'status', {
        status: 'closing',
        detail: signal ? `进程收到信号 ${signal}` : `进程退出码 ${code ?? '未知'}`,
      });
    });

    child.on('close', (code, signal) => {
      stdoutParser.flush();
      stderrParser.flush();
      finalize(record, code, signal);
    });

    const timeoutMs = Number.isFinite(Number(effectiveArgs.timeoutMs))
      ? Number(effectiveArgs.timeoutMs)
      : config.timeoutMs;
    if (timeoutMs > 0 && record.settled !== true) {
      record.timeoutTimer = setTimeout(() => {
        record.timeoutTimer = null;
        if (record.settled) return;
        record.timedOut = true;
        const message = '任务执行超时（超过 ' + formatDuration(timeoutMs) + '）已终止';
        record.error = message;
        pushEvent(record, 'error', { message });
        killProcess(record);
      }, timeoutMs);
      if (typeof record.timeoutTimer.unref === 'function') record.timeoutTimer.unref();
    }

    // @AI-Begin Yb4Nz 20261203 Claude Code
    // 长时间提醒：超过 warnTimeoutMs 推一条 notice，之后每隔 warnIntervalMs 再推；只提醒、绝不终止。
    // warnTimeoutMs <= 0 表示不提醒。间隔非法（<=0）时按 warnTimeoutMs 兜底。
    if (config.warnTimeoutMs > 0 && record.settled !== true) {
      const warnInterval = config.warnIntervalMs > 0 ? config.warnIntervalMs : config.warnTimeoutMs;
      const scheduleWarn = (delay) => {
        record.warnTimer = setTimeout(() => {
          record.warnTimer = null;
          if (record.settled) return;
          const elapsed = Math.max(0, Date.now() - record.startedAt);
          pushEvent(record, 'notice', {
            level: 'warn',
            text: '任务已运行 ' + formatDuration(elapsed) + '，仍在执行（不会自动终止）',
          });
          scheduleWarn(warnInterval);
        }, delay);
        if (typeof record.warnTimer.unref === 'function') record.warnTimer.unref();
      };
      scheduleWarn(config.warnTimeoutMs);
    }
    // @AI-End Yb4Nz 20261203 Claude Code
  }

  /**
   * 子进程关闭后推导终态（CONTRACT §3）。
   * @param {object} record 任务记录。
   * @param {number | null} code 退出码。
   * @param {string | null} signal 终止信号。
   * @returns {void}
   */
  function finalize(record, code, signal) {
    if (record.settled) return;
    record.exitCode = typeof code === 'number' ? code : null;
    record.finishedAt = Date.now();
    if (record.durationMs <= 0) record.durationMs = Math.max(0, record.finishedAt - record.startedAt);

    let status;
    if (record.timedOut) {
      status = 'timeout';
    } else if (record.cancelled) {
      status = 'killed';
    } else if (record.hasResult) {
      status = record.resultIsError ? 'failed' : 'completed';
    } else {
      status = code === 0 ? 'completed' : 'failed';
    }

    if (record.error === '') {
      if (status === 'failed') {
        if (typeof code === 'number') {
          record.error = 'Claude Code 进程异常退出（退出码 ' + code + '）';
        } else if (typeof signal === 'string' && signal !== '') {
          record.error = 'Claude Code 进程被信号 ' + signal + ' 终止';
        } else {
          record.error = 'Claude Code 进程异常退出且没有返回结果';
        }
      } else if (status === 'completed' && record.hasResult !== true) {
        record.error = '';
      }
    }

    // 失败但没有 error 事件时补一条，保证面板能看到原因（不静默）。
    if (status === 'failed' && record.errored !== true) {
      pushEvent(record, 'error', { message: record.error });
    }
    pushEvent(record, 'status', {
      status: 'done',
      detail: status === 'completed' ? '任务完成' : record.error,
    });
    finish(record, status);
  }
  // @AI-End J5fP8 20261113 DSH

  // @AI-Begin Uj7Ae 20261116 Claude Code
  /**
   * 启动中继目录扫描定时器（只在 relay 开启的任务上调用）。
   * @param {object} record 任务记录。
   * @returns {void}
   */
  function startRelayWatch(record) {
    if (record.relayTimer !== null || record.relayDir === '') return;
    const timer = setInterval(() => scanRelay(record), 150);
    if (typeof timer.unref === 'function') timer.unref();
    record.relayTimer = timer;
  }

  /**
   * 记录一次中继通道告警（同一文件只报一次，避免每 150ms 刷屏）。
   * @param {object} record 任务记录。
   * @param {string} key 去重键（通常是文件名）。
   * @param {string} text 中文告警。
   * @returns {void}
   */
  function warnRelayOnce(record, key, text) {
    if (record.relayWarned.has(key)) return;
    record.relayWarned.add(key);
    pushEvent(record, 'notice', { level: 'warn', text });
  }

  /**
   * 把审批入参序列化并按 4000 字符截断（沿用事件截断规则）。
   * @param {unknown} input 工具入参。
   * @returns {string} 截断后的 JSON 文本。
   */
  function relayInputText(input) {
    if (input === undefined || input === null) return '';
    let text;
    try {
      text = typeof input === 'string' ? input : JSON.stringify(input);
    } catch {
      text = '';
    }
    return typeof text === 'string' ? truncate(text, 4000) : '';
  }

  /**
   * 扫描中继目录，把新出现的 `req-*.json` 注册为待审批并发出 permission 事件。
   * @param {object} record 任务记录。
   * @returns {void}
   */
  function scanRelay(record) {
    if (record.settled || record.relayDir === '') return;
    // @AI-Begin G4s8W 20261119 Claude Code
    // 先结算已超时的待审批请求，避免过期请求在下一轮扫描里被当成新请求或误批准
    expirePending(record, Date.now());
    // @AI-End G4s8W 20261119 Claude Code
    let entries;
    try {
      entries = readdirSync(record.relayDir, { withFileTypes: true });
    } catch {
      // 目录已被清理（任务结束）或暂不可读：下一轮再试，不静默抛错
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const match = /^req-(.+)\.json$/.exec(name);
      if (!match) continue;
      const fileId = match[1];
      if (record.relaySeen.has(fileId)) continue;
      let payload;
      try {
        payload = JSON.parse(readFileSync(path.join(record.relayDir, name), 'utf8'));
      } catch (error) {
        warnRelayOnce(record, name, '读取权限请求失败（将重试）：' + messageOf(error));
        continue;
      }
      if (!isPlainObject(payload)) {
        record.relaySeen.add(fileId);
        warnRelayOnce(record, name, '权限请求格式非法，已忽略：' + name);
        continue;
      }
      record.relaySeen.add(fileId);
      const requestId = typeof payload.requestId === 'string' && payload.requestId !== ''
        ? payload.requestId
        : fileId;
      if (record.pendingPermissions.has(requestId)) continue;
      const toolName = typeof payload.toolName === 'string' && payload.toolName !== ''
        ? payload.toolName
        : '未知工具';
      const reason = typeof payload.reason === 'string' ? payload.reason : '';
      const toolUseId = typeof payload.toolUseId === 'string' ? payload.toolUseId : '';
      const input = relayInputText(payload.input);
      // @AI-Begin H5t9X 20261119 Claude Code
      const now = Date.now();
      const rawAt = Number(payload.at);
      // 异常时钟（at 明显在未来）时以当前时间为准，避免 expiresAt 永远不到期
      const at = Number.isFinite(rawAt) && rawAt <= now + 5000 ? rawAt : now;
      const rawTimeout = Number(payload.timeoutMs);
      // 小于 1000 视为缺省（不接受负值/NaN），并限制上限为一天
      const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1000
        ? Math.min(rawTimeout, 86400000)
        : RELAY_DEFAULT_TIMEOUT_MS;
      const expiresAt = at + timeoutMs;
      record.pendingPermissions.set(requestId, {
        requestId,
        toolName,
        toolUseId,
        reason,
        input,
        at,
        expiresAt,
      });
      pushEvent(record, 'permission', {
        phase: 'request',
        requestId,
        toolName,
        input,
        toolUseId,
        reason,
        at,
        expiresAt,
      });
      // @AI-End H5t9X 20261119 Claude Code
    }
  }

  // @AI-Begin J6u1Y 20261119 Claude Code
  /**
   * 记录一次已决历史（上限 200 条，超出时丢弃最早写入的一条）。
   * @param {object} record 任务记录。
   * @param {string} requestId 请求 id。
   * @param {'allow' | 'deny'} decision 决定。
   * @param {boolean} expired 是否因超时被自动拒绝。
   * @returns {void}
   */
  function rememberResolved(record, requestId, decision, expired) {
    const resolved = record?.relayResolved;
    if (!(resolved instanceof Map)) return;
    resolved.delete(requestId);
    resolved.set(requestId, { decision, at: Date.now(), expired });
    while (resolved.size > 200) {
      const oldest = resolved.keys().next();
      if (oldest.done) break;
      resolved.delete(oldest.value);
    }
  }

  /**
   * 结算已超时的待审批请求：尽力写 deny 决定、移出待审批集合并发出过期事件。
   * 写文件失败只告警，不能让扫描中断。
   * @param {object} record 任务记录。
   * @param {number} now 当前时间（毫秒）。
   * @returns {void}
   */
  function expirePending(record, now) {
    const pending = record?.pendingPermissions;
    if (!(pending instanceof Map) || pending.size === 0) return;
    for (const [requestId, item] of Array.from(pending.entries())) {
      if (!Number.isFinite(item.expiresAt)) continue;
      if (!(now >= item.expiresAt + RELAY_EXPIRE_GRACE_MS)) continue;
      const message = '等待用户授权超时，已自动拒绝';
      try {
        writeDecisionFile(record, requestId, { behavior: 'deny', message });
      } catch (error) {
        warnRelayOnce(record, 'expire-' + requestId, '权限请求超时自动拒绝失败：' + messageOf(error));
      }
      pending.delete(requestId);
      rememberResolved(record, requestId, 'deny', true);
      pushEvent(record, 'permission', {
        phase: 'decision',
        requestId,
        toolName: item.toolName,
        decision: 'deny',
        message,
        expired: true,
      });
    }
  }
  // @AI-End J6u1Y 20261119 Claude Code

  /**
   * 取最早的待审批请求（Map 插入顺序即到达顺序）。
   * @param {object} record 任务记录。
   * @returns {{ requestId: string, toolName: string, reason: string, at: number } | null} 公开字段。
   */
  function pendingPermissionOf(record) {
    const pending = record?.pendingPermissions;
    if (!(pending instanceof Map) || pending.size === 0) return null;
    const first = pending.values().next().value;
    return {
      requestId: first.requestId,
      toolName: first.toolName,
      // @AI-Begin K7v2Z 20261119 Claude Code
      input: first.input,
      toolUseId: first.toolUseId,
      expiresAt: first.expiresAt,
      // @AI-End K7v2Z 20261119 Claude Code
      reason: first.reason,
      at: first.at,
    };
  }

  /**
   * 原子写入决定文件（先写 `.tmp` 再 rename，避免 MCP server 读到半截 JSON）。
   * @param {object} record 任务记录。
   * @param {string} requestId 请求 id。
   * @param {{ behavior: 'allow' | 'deny', message?: string, updatedInput?: object }} decision 决定对象。
   * @returns {void}
   */
  function writeDecisionFile(record, requestId, decision) {
    if (record.relayDir === '') throw new Error('权限中继目录不存在');
    const target = path.join(record.relayDir, 'dec-' + requestId + '.json');
    const temp = target + '.tmp';
    writeFileSync(temp, JSON.stringify(decision), 'utf8');
    try {
      rmSync(target, { force: true });
    } catch {
      // 目标不存在或删除失败时继续尝试 rename，失败会由调用方收敛
    }
    renameSync(temp, target);
  }

  /**
   * 对某个待审批请求写决定、移出待审批集合并发出 `permission` 决定事件。
   *
   * @param {string} jobId 任务 id。
   * @param {string} [requestId] 请求 id；省略时取最早的待审批请求。
   * @param {'allow' | 'deny' | { behavior?: string, message?: string, updatedInput?: object }} decision 决定。
   * @param {string} [message] 拒绝原因（decision 为字符串时使用）。
   * @returns {{ ok: boolean, requestId?: string, code?: string, error?: string }} 结果；失败时 `code` 区分原因。
   */
  function resolvePermission(jobId, requestId, decision, message) {
    const record = jobs.get(String(jobId ?? ''));
    // @AI-Begin L8w3A 20261119 Claude Code
    if (!record) return { ok: false, code: 'job_not_found', error: '任务不存在：' + String(jobId ?? '') };
    // @AI-End L8w3A 20261119 Claude Code

    // @AI-Begin M9x4B 20261119 Claude Code
    // 先结算过期请求：超时后不得再被批准
    expirePending(record, Date.now());
    // @AI-End M9x4B 20261119 Claude Code

    const raw = isPlainObject(decision) ? decision : { behavior: decision, message };
    const behavior = raw.behavior === 'allow' ? 'allow' : raw.behavior === 'deny' ? 'deny' : '';
    // @AI-Begin N1y5C 20261119 Claude Code
    if (behavior === '') {
      return { ok: false, code: 'bad_decision', error: 'decision 必须是 allow 或 deny' };
    }
    // @AI-End N1y5C 20261119 Claude Code

    let targetId = typeof requestId === 'string' ? requestId.trim() : '';
    if (targetId === '') {
      const first = record.pendingPermissions.keys().next();
      // @AI-Begin P2z6D 20261119 Claude Code
      if (first.done) {
        return { ok: false, code: 'no_pending', error: '当前没有等待中的权限请求' };
      }
      // @AI-End P2z6D 20261119 Claude Code
      targetId = first.value;
    }
    const pending = record.pendingPermissions.get(targetId);
    // @AI-Begin Q3a7E 20261119 Claude Code
    if (!pending) {
      // 不在待审批集合里：区分「已超时自动拒绝」「已有决定」「从未见过」
      const resolved = record.relayResolved instanceof Map ? record.relayResolved.get(targetId) : undefined;
      if (resolved) {
        const expired = resolved.expired === true;
        return {
          ok: false,
          code: expired ? 'expired' : 'already_decided',
          error: expired
            ? '该权限请求已超时并自动拒绝：' + targetId
            : '该权限请求已有决定：' + targetId,
        };
      }
      return { ok: false, code: 'not_found', error: '找不到该权限请求：' + targetId };
    }
    // @AI-End Q3a7E 20261119 Claude Code

    /** @type {{ behavior: 'allow' | 'deny', message?: string, updatedInput?: object }} */
    const payload = { behavior };
    if (behavior === 'deny') {
      payload.message = typeof raw.message === 'string' && raw.message !== ''
        ? raw.message
        : '主任务拒绝了该权限请求';
    } else if (isPlainObject(raw.updatedInput)) {
      payload.updatedInput = raw.updatedInput;
    }

    try {
      writeDecisionFile(record, targetId, payload);
    } catch (error) {
      return { ok: false, error: '写入权限决定失败：' + messageOf(error) };
    }
    record.pendingPermissions.delete(targetId);
    // @AI-Begin R4b8F 20261119 Claude Code
    // 记入已决历史，便于重复提交时返回 already_decided
    rememberResolved(record, targetId, behavior, false);
    // @AI-End R4b8F 20261119 Claude Code
    pushEvent(record, 'permission', {
      phase: 'decision',
      requestId: targetId,
      toolName: pending.toolName,
      decision: behavior,
      message: payload.message ?? '',
    });
    return { ok: true, requestId: targetId };
  }

  /**
   * 任务终结清理：未决请求写 deny、清定时器、删除整个中继目录。
   * @param {object} record 任务记录。
   * @returns {void}
   */
  function cleanupRelay(record) {
    if (record.relayTimer !== null) {
      clearInterval(record.relayTimer);
      record.relayTimer = null;
    }
    if (record.relayDir === '') return;
    // 结束前再扫一次，尽量把刚写进来的请求也纳入自动拒绝
    scanRelay(record);
    const pending = Array.from(record.pendingPermissions.values());
    record.pendingPermissions.clear();
    for (const item of pending) {
      const message = '任务已结束，权限请求自动拒绝';
      try {
        writeDecisionFile(record, item.requestId, { behavior: 'deny', message });
        pushEvent(record, 'permission', {
          phase: 'decision',
          requestId: item.requestId,
          toolName: item.toolName,
          decision: 'deny',
          message,
        });
      } catch (error) {
        pushEvent(record, 'notice', {
          level: 'warn',
          text: '权限请求自动拒绝失败：' + messageOf(error),
        });
      }
    }
    const dir = record.relayDir;
    record.relayDir = '';
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      pushEvent(record, 'notice', { level: 'warn', text: '清理权限中继目录失败：' + messageOf(error) });
    }
  }
  // @AI-End Uj7Ae 20261116 Claude Code

  // @AI-Begin J6gQ9 20261113 DSH
  /**
   * 追加一条事件：分配 seq、写入环形缓冲、维护派生字段。
   *
   * @param {object} record 任务记录。
   * @param {string} type 事件类型（契约 §4 的 11 种之一）。
   * @param {object} [payload] 事件载荷。
   * @returns {object} 已入库的事件。
   */
  function pushEvent(record, type, payload) {
    const event = Object.assign({ seq: record.lastSeq + 1, at: Date.now(), type }, payload ?? {});
    record.lastSeq = event.seq;
    record.events.push(event);
    if (record.events.length > record.eventLimit) {
      const dropped = record.events.splice(0, record.events.length - record.eventLimit);
      record.baseSeq = dropped[dropped.length - 1].seq;
    }
    record.eventCount = record.events.length;
    applyEvent(record, event);
    return event;
  }

  /**
   * 把事件里的信息同步到任务摘要字段。
   * @param {object} record 任务记录。
   * @param {object} event 已入库的事件。
   * @returns {void}
   */
  function applyEvent(record, event) {
    // @AI-Begin Zd8Pw 20261203 Claude Code
    // 累积已产生的助手文本（带总量上限），供任务超时/取消时回传部分产出
    if (event.type === 'text' && typeof event.text === 'string' && event.text !== '') {
      const room = MAX_PARTIAL_TEXT_CHARS - record.partialText.length;
      if (room > 0) record.partialText += event.text.slice(0, room);
    }
    // @AI-End Zd8Pw 20261203 Claude Code
    if (event.type === 'init') {
      if (typeof event.sessionId === 'string' && event.sessionId !== '') record.claudeSessionId = event.sessionId;
      if (typeof event.model === 'string' && event.model !== '') record.model = event.model;
      return;
    }
    if (event.type === 'tool_use') {
      const name = typeof event.name === 'string' && event.name !== '' ? event.name : '未知工具';
      record.toolCounts.set(name, (record.toolCounts.get(name) ?? 0) + 1);
      return;
    }
    if (event.type === 'error') {
      record.errored = true;
      if (record.error === '' && typeof event.message === 'string') record.error = event.message;
      return;
    }
    if (event.type === 'result') {
      record.hasResult = true;
      record.resultText = typeof event.text === 'string' ? event.text : '';
      record.resultSubtype = typeof event.subtype === 'string' ? event.subtype : '';
      record.resultIsError = event.isError === true;
      record.costUsd = Number.isFinite(Number(event.costUsd)) ? Number(event.costUsd) : record.costUsd;
      record.numTurns = Number.isInteger(event.numTurns) ? event.numTurns : record.numTurns;
      record.resultDurationApiMs = Number.isFinite(Number(event.durationApiMs)) ? Number(event.durationApiMs) : 0;
      if (Number.isFinite(Number(event.durationMs)) && Number(event.durationMs) > 0) {
        record.durationMs = Number(event.durationMs);
      }
      if (typeof event.claudeSessionId === 'string' && event.claudeSessionId !== '') {
        record.claudeSessionId = event.claudeSessionId;
      }
    }
  }
  // @AI-End J6gQ9 20261113 DSH

  // @AI-Begin J7hR1 20261113 DSH
  /**
   * 丢弃最旧的**已结束**任务，直到数量回到 `maxJobs` 以内。
   * 全部都在运行时允许暂时超出上限，避免误杀正在跑的任务。
   * @returns {void}
   */
  function trimJobs() {
    const limit = Math.max(1, Math.floor(config.maxJobs));
    while (jobs.size > limit) {
      let oldest = null;
      for (const record of jobs.values()) {
        if (!isFinished(record)) continue;
        if (oldest === null || record.finishedAt < oldest.finishedAt) oldest = record;
      }
      if (oldest === null) return;
      jobs.delete(oldest.id);
    }
  }

  /**
   * 取消一个任务：不存在返回 `{ok:false,reason:'not-found'}`，已结束返回
   * `{ok:true,cancelled:false,status:<终态>}`，否则终止进程并返回
   * `{ok:true,cancelled:true,status:'killed'}`（终态由 close 落定）。
   *
   * @param {unknown} jobId 任务 id。
   * @returns {{ ok: boolean, cancelled?: boolean, status?: string, reason?: string }} 取消结果。
   */
  function cancelJob(jobId) {
    const record = jobs.get(String(jobId ?? ''));
    if (!record) return { ok: false, reason: 'not-found' };
    if (isFinished(record)) return { ok: true, cancelled: false, status: record.status };
    record.cancelled = true;
    record.error = record.error === '' ? '任务已被取消' : record.error;
    pushEvent(record, 'notice', { level: 'warn', text: '已请求取消任务' });
    killProcess(record);
    return { ok: true, cancelled: true, status: 'killed' };
  }

  /**
   * 读取内部记录（Host 侧用，不下发 HTTP）。
   * @param {unknown} jobId 任务 id。
   * @returns {object | null} 任务记录。
   */
  function getJob(jobId) {
    return jobs.get(String(jobId ?? '')) ?? null;
  }

  /**
   * 插件卸载：取消所有进行中的任务并停止接受新任务。
   * @returns {void}
   */
  function shutdown() {
    closed = true;
    for (const record of jobs.values()) {
      if (isFinished(record)) continue;
      record.cancelled = true;
      killProcess(record);
    }
  }
  // @AI-End J7hR1 20261113 DSH

  // @AI-Begin J8kS2 20261113 DSH
  /**
   * 把内部记录投影成契约 §3 的 JobSummary（字段顺序固定，不多不少）。
   * @param {object | null} record 任务记录。
   * @returns {object | null} JobSummary。
   */
  function publicJob(record) {
    if (!record) return null;
    return {
      id: record.id,
      // @AI-Begin J1sV3 20261113 DSH
      sessionId: record.ownerSessionId,
      // @AI-End J1sV3 20261113 DSH
      label: record.label,
      task: record.task,
      cwd: record.cwd,
      model: record.model,
      permissionMode: record.permissionMode,
      status: record.status,
      claudeSessionId: record.claudeSessionId,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      exitCode: record.exitCode,
      costUsd: record.costUsd,
      numTurns: record.numTurns,
      durationMs: record.durationMs,
      error: record.error,
      eventCount: record.eventCount,
      lastSeq: record.lastSeq,
      hasResult: record.hasResult,
      // @AI-Begin Io3Bf 20261116 Claude Code
      pendingPermission: pendingPermissionOf(record),
      // @AI-End Io3Bf 20261116 Claude Code
    };
  }

  /**
   * 全部任务的摘要，按 `startedAt` 倒序。
   * @param {number} [limit] 最多返回条数（默认 50，`/state` 用）。
   * @param {string} [sessionId] 只返回该 DSH 会话发起的任务；为空时返回空列表（不跨会话泄漏）。
   * @returns {object[]} JobSummary 数组。
   */
  function listJobs(limit = 50, sessionId = '') {
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 50;
    // @AI-Begin J2tW4 20261113 DSH
    const scope = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (scope === '') return [];
    return Array.from(jobs.values())
      .filter((record) => sameSessionId(record.ownerSessionId, scope))
      // @AI-End J2tW4 20261113 DSH
      // @AI-Begin J9pW7 20261113 DSH
      .sort((left, right) => right.startedAt - left.startedAt || right.order - left.order)
      // @AI-End J9pW7 20261113 DSH
      .slice(0, max)
      .map((record) => publicJob(record));
  }

  /**
   * 选「当前会话最近启动的任务」：只在同一 `ownerSessionId` 内挑选。
   * 会话 id 为空时返回 `null`（没有会话归属就不选，避免把别的会话的任务暴露出来）。
   * @param {string} [sessionId] DSH 会话 id。
   * @returns {object | null} 任务记录。
   */
  // @AI-Begin J5lY2 20261113 DSH
  function latestJobFor(sessionId = '') {
    const scope = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (scope === '') return null;
    let selected = null;
    for (const record of jobs.values()) {
      if (!sameSessionId(record.ownerSessionId, scope)) continue;
      if (selected === null || record.startedAt > selected.startedAt) selected = record;
      else if (record.startedAt === selected.startedAt && record.order > selected.order) selected = record;
    }
    return selected;
  }
  // @AI-End J5lY2 20261113 DSH

  /**
   * 取事件切片（seq 升序），并计算 `next` / `truncated`。
   *
   * @param {object | null} record 任务记录。
   * @param {number} [after] 只返回 seq > after 的事件。
   * @param {number} [limit] 最多返回条数（默认 400，上限 1000）。
   * @returns {{ events: object[], next: number, truncated: boolean }} 切片结果。
   */
  function jobEvents(record, after = 0, limit = 400) {
    const from = Number.isFinite(Number(after)) && Number(after) > 0 ? Math.floor(Number(after)) : 0;
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.min(1000, Math.floor(Number(limit)))
      : 400;
    if (!record) return { events: [], next: from, truncated: false };
    const truncated = record.baseSeq > 0 && from < record.baseSeq;
    const events = record.events.filter((event) => event.seq > from).slice(0, max);
    const next = events.length > 0 ? events[events.length - 1].seq : from;
    return { events, next, truncated };
  }

  /**
   * 任务总量与运行中数量（`/health` 用）。
   * @returns {{ total: number, running: number }} 统计。
   */
  function stats() {
    let running = 0;
    for (const record of jobs.values()) {
      if (!isFinished(record)) running += 1;
    }
    return { total: jobs.size, running };
  }

  return {
    config,
    startJob,
    cancelJob,
    // @AI-Begin Mv5Kh 20261116 Claude Code
    resolvePermission,
    // @AI-End Mv5Kh 20261116 Claude Code
    // @AI-Begin Pt9Jk 20261214 Claude Code
    sessionPermissionMode,
    setSessionPermissionMode,
    // @AI-End Pt9Jk 20261214 Claude Code
    getJob,
    listJobs,
    latestJobFor,
    jobEvents,
    publicJob,
    stats,
    shutdown,
  };
}
// @AI-End J8kS2 20261113 DSH
