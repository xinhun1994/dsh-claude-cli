// @AI-Begin R1aM3 20261113 DSH
/**
// @AI-Begin Rt9vQ 20261118 Claude Code
// @AI-Begin Ha7Bu 20261203 Claude Code
 * HTTP 路由（CONTRACT §5）：/health、/state、/cancel、/permission、/detect、/version、/config。
// @AI-End Ha7Bu 20261203 Claude Code
// @AI-End Rt9vQ 20261118 Claude Code
 *
 * 统一约束：仅本机回环可访问、响应 `application/json; charset=utf-8` + `cache-control: no-store`、
 * 方法不符 405、非法 JSON 400、内部错误 500，错误体固定为 `{ ok: false, error: '中文原因' }`。
 *
 * @module dsh-claude-cli/lib/routes
 */

import { detectClaude, resetClaudeCache } from './cli.js';
// @AI-Begin Hv6Qz 20261203 Claude Code
import { CONFIG_KEYS } from './config-edit.js';
// @AI-End Hv6Qz 20261203 Claude Code
// @AI-Begin Xk2bB 20261217 Claude Code
import { isTrustedAddress, normalizeAddress } from './net.js';
// @AI-End Xk2bB 20261217 Claude Code
import { DEFAULT_CONFIG, publicConfig } from './jobs.js';
import { isPlainObject, messageOf, sameSessionId } from './text.js';
// @AI-Begin Vr8nK 20261118 Claude Code
import { checkLatestVersion } from './version.js';
// @AI-End Vr8nK 20261118 Claude Code

/** 路由前缀（契约固定）。 */
export const ROUTE_PREFIX = '/api/dsh-claude-cli';

/** 请求体上限（1MB）：/cancel 与 /detect 的 body 都很小。 */
const MAX_BODY_BYTES = 1024 * 1024;

// @AI-Begin Xk3cC 20261217 Claude Code
// 回环集合与来源判定移到 lib/net.js：放行规则要在配置期校验、在路由期复用。
export { LOOPBACK_ADDRESSES, isTrustedAddress, normalizeAddress } from './net.js';
// @AI-End Xk3cC 20261217 Claude Code
// @AI-End R1aM3 20261113 DSH

// @AI-Begin R2bN4 20261113 DSH
/**
 * 读取请求头（大小写不敏感）。
 * @param {object} req Node `IncomingMessage`。
 * @param {string} name 头名（小写）。
 * @returns {string} 头值，缺失为空串。
 */
function headerOf(req, name) {
  const headers = req?.headers;
  if (!isPlainObject(headers) && typeof headers !== 'object') return '';
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : '';
  return value === undefined || value === null ? '' : String(value);
}

// @AI-Begin Xk4dD 20261217 Claude Code
/**
 * 判断请求是否来自可信来源（契约 §5 的安全边界）。
 *
 * 规则：来源地址命中回环集合或插件配置的 `trustedAddresses`，且
 * `sec-fetch-site` 不是 `cross-site`（挡住浏览器里跨站页面借道已放行的端口）。
 *
 * 未配置 `trustedAddresses` 时行为与旧版完全一致：只认本机回环。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {readonly string[]} [trustedAddresses] 额外放行的地址 / IPv4 CIDR 规则。
 * @returns {boolean} 可信返回 true。
 */
export function isTrustedRequest(req, trustedAddresses = []) {
  const remote = String(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? '');
  if (!isTrustedAddress(remote, trustedAddresses)) return false;
  if (headerOf(req, 'sec-fetch-site') === 'cross-site') return false;
  return true;
}
// @AI-End Xk4dD 20261217 Claude Code

/**
 * 写 JSON 响应（带契约要求的两个响应头）。
 * @param {object} res Node `ServerResponse`。
 * @param {number} status HTTP 状态码。
 * @param {object} payload 响应体（可 JSON 序列化的对象）。
 * @returns {void}
 */
export function writeJson(res, status, payload) {
  if (!res || typeof res.end !== 'function') return;
  let body;
  try {
    body = JSON.stringify(payload ?? {});
  } catch (error) {
    body = JSON.stringify({ ok: false, error: '响应序列化失败：' + messageOf(error) });
    status = 500;
  }
  try {
    res.statusCode = status;
    if (typeof res.setHeader === 'function') {
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
    }
    res.end(body);
  } catch {
    // 连接已被对端关闭：无法再交付任何东西，保持静默（已尽力）。
  }
}

/**
 * 读取并解析 JSON 请求体。
 *
 * 空 body 视为 `{}`；超过 1MB、非 UTF-8 JSON、或 JSON 不是对象时抛错，错误对象带
 * `statusCode = 400` 与中文说明，供上层写错误体。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {{ maxBytes?: number }} [options] 体积上限。
 * @returns {Promise<object>} 解析出的对象。
 */
export function readJsonBody(req, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : MAX_BODY_BYTES;
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let done = false;

    /**
     * 构造 400 错误。
     * @param {string} message 中文原因。
     * @returns {Error} 带 statusCode 的错误。
     */
    function badRequest(message) {
      const error = new Error(message);
      error.statusCode = 400;
      return error;
    }

    if (typeof req?.on !== 'function') {
      resolve({});
      return;
    }

    req.on('data', (chunk) => {
      if (done) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf8');
      size += buffer.length;
      if (size > maxBytes) {
        done = true;
        reject(badRequest('请求体过大（上限 ' + maxBytes + ' 字节）'));
        return;
      }
      chunks.push(buffer);
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(badRequest('读取请求体失败：' + messageOf(error)));
    });
    req.on('aborted', () => {
      if (done) return;
      done = true;
      reject(badRequest('请求被中断'));
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') {
        resolve({});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        reject(badRequest('请求体不是合法 JSON：' + messageOf(error)));
        return;
      }
      if (!isPlainObject(parsed)) {
        reject(badRequest('请求体必须是 JSON 对象'));
        return;
      }
      resolve(parsed);
    });
  });
}
// @AI-End R2bN4 20261113 DSH

// @AI-Begin R3cP5 20261113 DSH
/**
 * 解析非负整数查询参数。
 * @param {string | null} raw 原始值。
 * @param {number} fallback 默认值。
 * @returns {number} 非负整数。
 */
function parseNonNegativeInt(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

/**
 * 取 `/state` 的查询参数（URL 可能不合法，兜底成空查询）。
 * @param {object} req Node `IncomingMessage`。
 * @returns {URLSearchParams} 查询参数。
 */
function queryOf(req) {
  try {
    return new URL(String(req?.url ?? '/'), 'http://127.0.0.1').searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/**
 * 精简 claude 探测结果，只保留契约 §5.1 的五个字段。
 * @param {{ found: boolean, path: string, version: string, error: string, detectedAt: number }} detection 探测结果。
 * @returns {{ found: boolean, path: string, version: string, error: string, detectedAt: number }} 可下发对象。
 */
function publicClaude(detection) {
  const source = isPlainObject(detection) ? detection : {};
  const found = source.found === true;
  const error = typeof source.error === 'string' ? source.error : '';
  return {
    found,
    path: typeof source.path === 'string' ? source.path : '',
    version: typeof source.version === 'string' ? source.version : '',
    error: found ? error : error || '未找到 Claude Code CLI',
    detectedAt: Number.isFinite(Number(source.detectedAt)) ? Number(source.detectedAt) : Date.now(),
  };
}

/**
 * 处理 `GET /health`。
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ registry: object, config: object, plugin: { name: string, version: string }, detect: Function }} state 插件状态。
 * @returns {void}
 */
export function handleHealth(req, res, state) {
  const detection = state.detect({ override: state.config?.claudePath ?? '' });
  writeJson(res, 200, {
    ok: true,
    now: Date.now(),
    plugin: { name: state.plugin.name, version: state.plugin.version },
    claude: publicClaude(detection),
    config: publicConfig(state.config),
    jobs: state.registry.stats(),
  });
}

/**
 * 处理 `GET /state`（契约 §5.2）。
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ registry: object }} state 插件状态。
 * @returns {void}
 */
export function handleState(req, res, state) {
  const query = queryOf(req);
  const sessionId = (query.get('sessionId') ?? '').trim();
  const jobId = (query.get('jobId') ?? '').trim();
  const after = parseNonNegativeInt(query.get('after'), 0);
  const limit = Math.min(1000, Math.max(1, parseNonNegativeInt(query.get('limit'), 400)));

  // @AI-Begin R6nF3 20261113 DSH
  // 选中任务也必须属于请求会话：显式 jobId 跨会话时视为未选中，避免事件跨会话泄漏。
  const explicit = jobId !== '' ? state.registry.getJob(jobId) : null;
  const record = explicit
    ? (sameSessionId(explicit.ownerSessionId, sessionId) ? explicit : null)
    : state.registry.latestJobFor(sessionId);
  // @AI-End R6nF3 20261113 DSH
  const slice = state.registry.jobEvents(record, after, limit);
  writeJson(res, 200, {
    ok: true,
    now: Date.now(),
    sessionId,
    selectedJobId: record ? record.id : null,
    // @AI-Begin Rx4Nb 20261116 Claude Code
    pendingPermission: record ? (state.registry.publicJob(record)?.pendingPermission ?? null) : null,
    // @AI-End Rx4Nb 20261116 Claude Code
    // @AI-Begin Sy1Dn 20261214 Claude Code
    // 会话级权限模式：旧宿主/假 registry 没有该方法时按默认 auto 处理，不报错
    permissionMode: typeof state.registry.sessionPermissionMode === 'function'
      ? state.registry.sessionPermissionMode(sessionId)
      : 'auto',
    // @AI-End Sy1Dn 20261214 Claude Code
    // @AI-Begin R5eS9 20261113 DSH
    jobs: state.registry.listJobs(50, sessionId),
    // @AI-End R5eS9 20261113 DSH
    events: slice.events,
    next: slice.next,
    truncated: slice.truncated,
  });
}
// @AI-End R3cP5 20261113 DSH

// @AI-Begin R4dQ6 20261113 DSH
/**
 * 处理 `POST /cancel`（契约 §5.3）。
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ registry: object }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handleCancel(req, res, state) {
  const body = await readJsonBody(req);
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : String(body.jobId ?? '').trim();
  if (jobId === '') {
    writeJson(res, 400, { ok: false, error: '缺少 jobId' });
    return;
  }
  const result = state.registry.cancelJob(jobId);
  if (result.ok !== true) {
    writeJson(res, 404, { ok: false, error: '任务不存在：' + jobId });
    return;
  }
  writeJson(res, 200, { ok: true, cancelled: result.cancelled === true, status: result.status });
}

// @AI-Begin S5c9G 20261119 Claude Code
/**
 * 处理 `POST /permission`：用户在面板上批准/拒绝 Claude CLI 的权限请求。
 *
 * 失败时带可区分的 `code`，供面板提示「已过期」「已处理」等场景：
 * job_not_found / no_pending / not_found → 404，expired / already_decided → 409，
 * bad_decision → 400，其他 → 500。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ registry: object }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handlePermission(req, res, state) {
  const body = await readJsonBody(req);
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : String(body.jobId ?? '').trim();
  if (jobId === '') {
    writeJson(res, 400, { ok: false, code: 'bad_request', error: '缺少 jobId' });
    return;
  }
  const decisionValue = typeof body.decision === 'string' ? body.decision.trim() : '';
  if (decisionValue !== 'allow' && decisionValue !== 'deny') {
    writeJson(res, 400, { ok: false, code: 'bad_decision', error: 'decision 必须是 allow 或 deny' });
    return;
  }
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  const message = typeof body.message === 'string' ? body.message : '';
  const result = state.registry.resolvePermission(jobId, requestId, {
    behavior: decisionValue,
    message,
  });
  if (result.ok === true) {
    writeJson(res, 200, { ok: true, requestId: result.requestId, decision: decisionValue });
    return;
  }
  const code = typeof result.code === 'string' && result.code !== '' ? result.code : 'internal_error';
  const status = code === 'job_not_found' || code === 'no_pending' || code === 'not_found'
    ? 404
    : code === 'expired' || code === 'already_decided'
      ? 409
      : code === 'bad_decision'
        ? 400
        : 500;
  writeJson(res, status, {
    ok: false,
    code,
    error: typeof result.error === 'string' && result.error !== '' ? result.error : '权限处理失败',
  });
}
// @AI-End S5c9G 20261119 Claude Code

// @AI-Begin Tz7Fp 20261214 Claude Code
/**
 * 处理 `POST /permission-mode`：切换某个 DSH 会话的权限模式。
 *
 * 只改内存态，只影响该会话之后新启动的任务；不写配置文件、不落盘。
 * 参数非法 400，宿主 registry 不支持时 409。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ registry: object }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handlePermissionMode(req, res, state) {
  const body = await readJsonBody(req);
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  if (sessionId === '') {
    writeJson(res, 400, { ok: false, error: '缺少 sessionId' });
    return;
  }
  const validModes = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];
  if (typeof body.permissionMode !== 'string' || !validModes.includes(body.permissionMode)) {
    writeJson(res, 400, {
      ok: false,
      error: 'permissionMode 取值不合法：' + String(body.permissionMode),
    });
    return;
  }
  if (typeof state.registry.setSessionPermissionMode !== 'function') {
    writeJson(res, 409, { ok: false, error: '当前宿主不支持会话级权限模式' });
    return;
  }
  const result = state.registry.setSessionPermissionMode(sessionId, body.permissionMode);
  if (result?.ok !== true) {
    writeJson(res, 400, {
      ok: false,
      error: typeof result?.error === 'string' && result.error !== '' ? result.error : '设置权限模式失败',
    });
    return;
  }
  writeJson(res, 200, {
    ok: true,
    sessionId: result.sessionId ?? sessionId,
    permissionMode: result.permissionMode,
  });
}
// @AI-End Tz7Fp 20261214 Claude Code

/**
 * 处理 `POST /detect`（契约 §5.4）：清缓存后重新探测，返回与 `/health` 相同的 claude 对象。
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ config: object }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handleDetect(req, res, state) {
  // 先吃掉 body（可能为空），避免客户端等待；内容不参与探测。
  await readJsonBody(req).catch(() => ({}));
  state.resetDetect();
  const detection = state.detect({ override: state.config?.claudePath ?? '', force: true });
  writeJson(res, 200, { ok: true, now: Date.now(), claude: publicClaude(detection) });
}

// @AI-Begin Vq5nT 20261118 Claude Code
/** 交给用户复制的升级命令（契约固定）。 */
export const INSTALL_COMMAND = 'npm i -g @anthropic-ai/claude-code@latest';

/**
 * 处理 `GET /version`（契约 §5.5）：比较本机 CLI 与 npm 最新版。
 *
 * 查询失败仍返回 `ok:true`（额外带中文 `error`），避免前端把「查不到」当成接口异常。
 * `?force=1` 跳过内存缓存（面板手动强刷用）。
 *
 * @AI-Begin Hw3pZ 20261118 Claude Code
 * 本机版本直接复用 `state.detect()` 的探测结果：与 `/health` 同一套逻辑，`claudePath`
 * 配置生效、命中同一份探测缓存，避免默认路径二次探测拿到空版本导致 `hasUpdate` 恒为 false。
 * @AI-End Hw3pZ 20261118 Claude Code
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ detect: Function, checkVersion: Function }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handleVersion(req, res, state) {
  const query = queryOf(req);
  const force = query.get('force') === '1';
  // @AI-Begin Jq7rN 20261118 Claude Code
  const detection = state.detect({ override: state.config?.claudePath ?? '', force });
  const result = await state.checkVersion({ force, current: detection?.version ?? '' });
  // @AI-End Jq7rN 20261118 Claude Code
  const source = isPlainObject(result) ? result : {};
  const checkedAt = Number(source.checkedAt);
  const payload = {
    ok: true,
    now: Date.now(),
    current: typeof source.current === 'string' ? source.current : '',
    latest: typeof source.latest === 'string' ? source.latest : '',
    hasUpdate: source.hasUpdate === true,
    checkedAt: Number.isFinite(checkedAt) ? checkedAt : Date.now(),
    installCommand: INSTALL_COMMAND,
  };
  if (typeof source.error === 'string' && source.error !== '') payload.error = source.error;
  writeJson(res, 200, payload);
}
// @AI-End Vq5nT 20261118 Claude Code

// @AI-Begin Ib2Cv 20261203 Claude Code
/** `configEditor` 缺失时的保存失败说明（409）。 */
const CONFIG_SAVE_DISABLED = '当前 profile 不支持保存插件配置（缺少 configEditor），请手工编辑 cordis.patch.yml';

/**
 * 按固定键顺序复制配置（补默认值、克隆数组）。
 * @param {unknown} source 配置来源。
 * @returns {Record<string, unknown>} 配置副本。
 */
function cloneConfigView(source) {
  const config = {};
  for (const key of CONFIG_KEYS) {
    const value = isPlainObject(source) ? source[key] : undefined;
    const current = value === undefined ? DEFAULT_CONFIG[key] : value;
    config[key] = Array.isArray(current) ? current.slice() : current;
  }
  return config;
}

/**
 * 处理 `GET /config`：下发 `{ ok, canSave, config, defaults }`。
 *
 * `configManager` 缺失时（老测试 / 降级）返回 `canSave:false` 与当前配置、默认配置，
 * 让设置页仍能渲染成只读表单。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ config?: object, configManager?: object }} state 插件状态。
 * @returns {void}
 */
export function handleConfigGet(req, res, state) {
  const manager = state.configManager;
  if (manager !== undefined && manager !== null && typeof manager.describe === 'function') {
    const described = manager.describe();
    writeJson(res, 200, {
      ok: true,
      canSave: described.canSave === true,
      config: described.config,
      defaults: described.defaults,
    });
    return;
  }
  writeJson(res, 200, {
    ok: true,
    canSave: false,
    config: cloneConfigView(state.config),
    defaults: cloneConfigView(DEFAULT_CONFIG),
  });
}
// @AI-End Ib2Cv 20261203 Claude Code

// @AI-Begin Jc6Dw 20261203 Claude Code
/**
 * 处理 `POST /config`：body 为 `{ config: {...} }`，交给 configManager 校验并写盘。
 *
 * 失败时直接写统一错误体，保留 save 抛出的中文原因与 statusCode：
 * 校验失败 400，宿主无编辑能力 409，写盘异常 500。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {{ configManager?: object }} state 插件状态。
 * @returns {Promise<void>} 完成 Promise。
 */
export async function handleConfigPost(req, res, state) {
  const manager = state.configManager;
  if (manager === undefined || manager === null || typeof manager.save !== 'function') {
    writeJson(res, 409, { ok: false, error: CONFIG_SAVE_DISABLED });
    return;
  }
  const body = await readJsonBody(req, { maxBytes: 64 * 1024 });
  try {
    const result = await manager.save(body.config);
    writeJson(res, 200, { ok: true, config: result.config });
  } catch (error) {
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    const message = typeof error?.message === 'string' && error.message !== '' ? error.message : messageOf(error);
    writeJson(res, statusCode, { ok: false, error: message });
  }
}
// @AI-End Jc6Dw 20261203 Claude Code

// @AI-Begin Bq4Nx 20261216 Claude Code
/**
 * 处理 `/config`：按请求方法分发到已有的 GET / POST 处理器。
 *
 * `/config` 合并为单条 exact 路由（Host 对同路径只允许注册一条），
 * 由 `wrapMethods` 保证非 GET/POST 方法统一返回 405。
 *
 * @param {object} req Node `IncomingMessage`。
 * @param {object} res Node `ServerResponse`。
 * @param {object} state 插件状态。
 * @returns {void | Promise<void>} 分发结果。
 */
function handleConfig(req, res, state) {
  const method = String(req?.method ?? '').toUpperCase();
  if (method === 'POST') return handleConfigPost(req, res, state);
  return handleConfigGet(req, res, state);
}
// @AI-End Bq4Nx 20261216 Claude Code

/**
 * 包装处理器：回环校验 → 方法校验 → 执行 → 统一错误体。
 *
 * @param {string} label 路由名（中文错误信息用）。
 * @param {string} method 允许的方法（'GET' | 'POST'）。
 * @param {(req: object, res: object, state: object) => void | Promise<void>} handler 业务处理器。
 * @param {object} state 插件状态。
 * @returns {(req: object, res: object) => Promise<void>} 包裹后的处理器。
 */
function wrap(label, method, handler, state) {
  return async function routeHandler(req, res) {
    try {
      // @AI-Begin Xk5eE 20261217 Claude Code
      if (!isTrustedRequest(req, state?.config?.trustedAddresses ?? [])) {
        // 带上实际来源地址：非回环部署排障时一眼看出该把哪个地址加进 trustedAddresses。
        const remote = normalizeAddress(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? '');
        const hint = remote === '' ? '' : `；本次请求来源：${remote}（请把它加进插件配置 trustedAddresses，或改用其网段 CIDR）`;
        writeJson(res, 403, { ok: false, error: `仅允许本机回环地址访问该接口${hint}` });
        return;
      }
      // @AI-End Xk5eE 20261217 Claude Code
      const actual = String(req?.method ?? '').toUpperCase();
      if (actual !== method) {
        if (typeof res?.setHeader === 'function') res.setHeader('allow', method);
        writeJson(res, 405, { ok: false, error: label + ' 只接受 ' + method + ' 请求' });
        return;
      }
      await handler(req, res, state);
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      const message = statusCode === 400
        ? messageOf(error)
        : label + ' 处理失败：' + messageOf(error);
      writeJson(res, statusCode, { ok: false, error: message });
    }
  };
}

// @AI-Begin Zr8Wm 20261216 Claude Code
/**
 * 包装处理器（多方法）：与 `wrap` 同构，允许一组 HTTP 方法。
 *
 * `allow` 头写全部方法（如 `GET, POST`），405 文案也列出全部方法；
 * 回环校验 403、错误统一 500/400 的兜底逻辑与 `wrap` 保持一致。
 *
 * @param {string} label 路由名（中文错误信息用）。
 * @param {string[]} methods 允许的方法（如 ['GET', 'POST']）。
 * @param {(req: object, res: object, state: object) => void | Promise<void>} handler 业务处理器。
 * @param {object} state 插件状态。
 * @returns {(req: object, res: object) => Promise<void>} 包裹后的处理器。
 */
function wrapMethods(label, methods, handler, state) {
  return async function routeHandler(req, res) {
    try {
      // @AI-Begin Xk6fF 20261217 Claude Code
      if (!isTrustedRequest(req, state?.config?.trustedAddresses ?? [])) {
        // 带上实际来源地址：非回环部署排障时一眼看出该把哪个地址加进 trustedAddresses。
        const remote = normalizeAddress(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? '');
        const hint = remote === '' ? '' : `；本次请求来源：${remote}（请把它加进插件配置 trustedAddresses，或改用其网段 CIDR）`;
        writeJson(res, 403, { ok: false, error: `仅允许本机回环地址访问该接口${hint}` });
        return;
      }
      // @AI-End Xk6fF 20261217 Claude Code
      const actual = String(req?.method ?? '').toUpperCase();
      if (!methods.includes(actual)) {
        if (typeof res?.setHeader === 'function') res.setHeader('allow', methods.join(', '));
        writeJson(res, 405, { ok: false, error: label + ' 只接受 ' + methods.join(' / ') + ' 请求' });
        return;
      }
      await handler(req, res, state);
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      const message = statusCode === 400
        ? messageOf(error)
        : label + ' 处理失败：' + messageOf(error);
      writeJson(res, statusCode, { ok: false, error: message });
    }
  };
}
// @AI-End Zr8Wm 20261216 Claude Code

/**
// @AI-Begin Vb7mR 20261118 Claude Code
// @AI-Begin U7e2J 20261119 Claude Code
// @AI-Begin Kd9Ex 20261203 Claude Code
// @AI-Begin Qw6Lp 20261216 Claude Code
 * 生成交给 `ctx.webServer.register` 的路由表（8 条 exact 路由）。
 * `config` 合并为单条路由，按方法分发 GET/POST。
// @AI-End Qw6Lp 20261216 Claude Code
// @AI-End Kd9Ex 20261203 Claude Code
// @AI-End U7e2J 20261119 Claude Code
// @AI-End Vb7mR 20261118 Claude Code
 *
 * @param {{
 *   registry: object,
 *   config: object,
 *   plugin: { name: string, version: string },
 *   detect?: Function,
 *   resetDetect?: Function,
// @AI-Begin Vd6qT 20261118 Claude Code
 *   checkVersion?: Function,
// @AI-End Vd6qT 20261118 Claude Code
// @AI-Begin Le4Fy 20261203 Claude Code
 *   configManager?: object,
// @AI-End Le4Fy 20261203 Claude Code
 * }} options 插件状态；`detect`/`resetDetect` 仅供测试注入（缺省用 lib/cli.js 的真实探测）。
 * @returns {{ kind: 'exact', path: string, handler: (req: object, res: object) => Promise<void> }[]} 路由表。
 */
export function buildRoutes(options) {
  const state = {
    registry: options.registry,
    config: options.config,
    plugin: options.plugin,
    detect: typeof options.detect === 'function' ? options.detect : detectClaude,
    resetDetect: typeof options.resetDetect === 'function' ? options.resetDetect : resetClaudeCache,
    // @AI-Begin Vf2wN 20261118 Claude Code
    checkVersion: typeof options.checkVersion === 'function' ? options.checkVersion : checkLatestVersion,
    // @AI-End Vf2wN 20261118 Claude Code
    // @AI-Begin Mf8Gz 20261203 Claude Code
    configManager: options.configManager,
    // @AI-End Mf8Gz 20261203 Claude Code
  };
  return [
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/health',
      handler: wrap('/health', 'GET', handleHealth, state),
    },
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/state',
      handler: wrap('/state', 'GET', handleState, state),
    },
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/cancel',
      handler: wrap('/cancel', 'POST', handleCancel, state),
    },
    // @AI-Begin T6d1H 20261119 Claude Code
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/permission',
      handler: wrap('/permission', 'POST', handlePermission, state),
    },
    // @AI-End T6d1H 20261119 Claude Code
    // @AI-Begin Ub2Gr 20261214 Claude Code
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/permission-mode',
      handler: wrap('/permission-mode', 'POST', handlePermissionMode, state),
    },
    // @AI-End Ub2Gr 20261214 Claude Code
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/detect',
      handler: wrap('/detect', 'POST', handleDetect, state),
    },
    // @AI-Begin Vh9kR 20261118 Claude Code
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/version',
      handler: wrap('/version', 'GET', handleVersion, state),
    },
    // @AI-End Vh9kR 20261118 Claude Code
    // @AI-Begin Ht5Ky 20261216 Claude Code
    {
      kind: 'exact',
      path: ROUTE_PREFIX + '/config',
      handler: wrapMethods('/config', ['GET', 'POST'], handleConfig, state),
    },
    // @AI-End Ht5Ky 20261216 Claude Code
  ];
}
// @AI-End R4dQ6 20261113 DSH
