// @AI-Begin Ps1Aq 20261116 Claude Code
/**
 * 权限中继 MCP stdio server（零第三方依赖，手写 JSON-RPC over stdio）。
 *
 * Claude Code 通过 `--permission-prompt-tool mcp__dsh_perm__approve` 调用本 server 的
 * `approve` 工具；本 server 把审批请求写成文件队列，等插件（主任务）写入决定后原样返回。
 *
 * 通道目录来自 `process.env.CCCLI_RELAY_DIR`：
 * - 本 server 写 `req-<requestId>.json`；
 * - 每 200ms 轮询 `dec-<requestId>.json`，最长等 600 秒（可用 `CCCLI_RELAY_TIMEOUT_MS` 覆盖）。
 *
 * 独立启动：`CCCLI_RELAY_DIR=<目录> node lib/perm-server.mjs`
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** MCP 协议版本（契约固定）。 */
const PROTOCOL_VERSION = '2024-11-05';

/** server 身份（契约固定）。 */
const SERVER_INFO = Object.freeze({ name: 'dsh-claude-cli-perm', version: '0.1.0' });

/** 默认审批等待上限（毫秒）。 */
const DEFAULT_TIMEOUT_MS = 600000;

/** 默认轮询间隔（毫秒）。 */
const DEFAULT_POLL_MS = 200;

/** 唯一的 MCP 工具定义（契约 §9，逐字固定）。 */
const APPROVE_TOOL = Object.freeze({
  name: 'approve',
  description: 'Ask the DSH main task to authorize a Claude Code tool use. Always call this when a tool needs approval.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' },
      reason: { type: 'string' },
    },
    required: ['tool_name'],
  },
});

/** 尚未触发的等待定时器（stdin 关闭时统一清理，避免留下活动句柄）。 */
const activeTimers = new Set();
// @AI-End Ps1Aq 20261116 Claude Code

// @AI-Begin Ps2Br 20261116 Claude Code
/**
 * 判断是否为普通对象。
 * @param {unknown} value 待判断值。
 * @returns {boolean} 普通对象返回 true。
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把异常收敛成可展示的短句。
 * @param {unknown} error 异常或字符串。
 * @returns {string} 非空错误描述。
 */
function messageOf(error) {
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
 * 读取正整数环境变量，非法时回落默认值。
 * @param {string} name 环境变量名。
 * @param {number} fallback 默认值。
 * @returns {number} 正整数。
 */
function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 写一行 JSON-RPC 响应到 stdout（stdout 只允许出现协议消息）。
 * @param {object} message 响应对象。
 * @returns {void}
 */
function writeMessage(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

/**
 * 写成功响应。
 * @param {string | number | null} id 请求 id。
 * @param {object} result 结果。
 * @returns {void}
 */
function writeResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

/**
 * 写 JSON-RPC 错误响应。
 * @param {string | number | null} id 请求 id。
 * @param {number} code 错误码。
 * @param {string} message 中文错误说明。
 * @returns {void}
 */
function writeError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

/**
 * 构造「通道异常」时的工具结果：默认拒绝，绝不默认放行。
 * @param {string} message 中文原因。
 * @returns {{ content: Array<{ type: string, text: string }>, isError: boolean }} MCP 工具结果。
 */
function channelFailure(message) {
  return {
    content: [{ type: 'text', text: JSON.stringify({ behavior: 'deny', message }) }],
    isError: true,
  };
}
// @AI-End Ps2Br 20261116 Claude Code

// @AI-Begin Ps3Cs 20261116 Claude Code
/**
 * 等待指定毫秒（定时器登记在 activeTimers，关闭时统一清理）。
 * @param {number} ms 毫秒数。
 * @returns {Promise<void>} 等待 Promise。
 */
function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      resolve();
    }, ms);
    activeTimers.add(timer);
  });
}

/**
 * 读取环境变量里的中继目录（去空白）。
 * @returns {string} 目录绝对路径；未配置为空串。
 */
function relayDirOf() {
  return typeof process.env.CCCLI_RELAY_DIR === 'string' ? process.env.CCCLI_RELAY_DIR.trim() : '';
}

/**
 * 生成本次审批的 requestId（文件名安全）。
 * @returns {string} `r` + 32 位十六进制。
 */
function createRequestId() {
  return 'r' + randomUUID().replace(/-/g, '');
}

/**
 * 原子写文件：先写 `.tmp` 再 rename，避免轮询方读到半截 JSON。
 * @param {string} target 目标文件。
 * @param {unknown} payload 可 JSON 序列化的内容。
 * @returns {void}
 */
function writeJsonAtomically(target, payload) {
  const temp = target + '.tmp';
  writeFileSync(temp, JSON.stringify(payload), 'utf8');
  try {
    rmSync(target, { force: true });
  } catch {
    // 目标不存在或删除失败时继续尝试 rename，失败会由调用方收敛
  }
  renameSync(temp, target);
}

/**
 * 读取决定文件。
 * @param {string} relayDir 中继目录。
 * @param {string} requestId 请求 id。
 * @returns {{ state: 'missing' | 'invalid' | 'ok', value?: unknown }} 读取结果。
 */
function readDecision(relayDir, requestId) {
  const file = path.join(relayDir, 'dec-' + requestId + '.json');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { state: 'missing' };
  }
  try {
    return { state: 'ok', value: JSON.parse(text) };
  } catch {
    return { state: 'invalid' };
  }
}

/**
 * 轮询决定文件直到出现、超时或格式非法。
 * @param {string} relayDir 中继目录。
 * @param {string} requestId 请求 id。
 * @param {number} timeoutMs 最长等待毫秒数。
 * @param {number} pollMs 轮询间隔毫秒数。
 * @returns {Promise<{ state: 'ok' | 'timeout' | 'invalid', value?: unknown }>} 读取结果。
 */
async function waitForDecision(relayDir, requestId, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const read = readDecision(relayDir, requestId);
    if (read.state === 'ok') {
      try {
        rmSync(path.join(relayDir, 'dec-' + requestId + '.json'), { force: true });
      } catch {
        // 清理决定文件失败不影响返回结果，目录会由插件在任务结束时整体删除
      }
      return { state: 'ok', value: read.value };
    }
    if (read.state === 'invalid') return { state: 'invalid' };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { state: 'timeout' };
    await sleep(Math.min(pollMs, remaining));
  }
}
// @AI-End Ps3Cs 20261116 Claude Code

// @AI-Begin Ps4Dt 20261116 Claude Code
/**
 * `tools/call` 的 approve 实现：写请求文件 → 等决定文件 → 原样 JSON 化返回。
 * @param {object} rawArgs MCP 工具入参。
 * @returns {Promise<{ content: Array<{ type: string, text: string }>, isError: boolean }>} MCP 工具结果。
 */
async function approve(rawArgs) {
  const args = isPlainObject(rawArgs) ? rawArgs : {};
  const toolName = typeof args.tool_name === 'string' ? args.tool_name.trim() : '';
  if (toolName === '') return channelFailure('审批请求缺少 tool_name');

  const relayDir = relayDirOf();
  if (relayDir === '') return channelFailure('审批超时/通道不可用');
  try {
    if (!statSync(relayDir).isDirectory()) return channelFailure('审批超时/通道不可用');
  } catch {
    return channelFailure('审批超时/通道不可用');
  }

  const requestId = createRequestId();
  // @AI-Begin A7k2Q 20261119 Claude Code
  // 只读取一次超时配置：请求文件与等待逻辑共用同一个值，避免两次读到不同环境值
  const timeoutMs = numberEnv('CCCLI_RELAY_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
  // @AI-End A7k2Q 20261119 Claude Code
  const request = {
    requestId,
    toolName,
    input: isPlainObject(args.input) ? args.input : {},
    toolUseId: typeof args.tool_use_id === 'string' ? args.tool_use_id : '',
    reason: typeof args.reason === 'string' ? args.reason : '',
    at: Date.now(),
    // @AI-Begin B8m3R 20261119 Claude Code
    // 把本侧等待上限告知主任务，用于计算待审批请求的过期时间
    timeoutMs,
    // @AI-End B8m3R 20261119 Claude Code
  };
  try {
    writeJsonAtomically(path.join(relayDir, 'req-' + requestId + '.json'), request);
  } catch {
    return channelFailure('审批超时/通道不可用');
  }

  const waited = await waitForDecision(
    relayDir,
    requestId,
    // @AI-Begin C9n4S 20261119 Claude Code
    timeoutMs,
    // @AI-End C9n4S 20261119 Claude Code
    numberEnv('CCCLI_RELAY_POLL_MS', DEFAULT_POLL_MS),
  );
  if (waited.state === 'timeout') return channelFailure('审批超时/通道不可用');
  if (waited.state === 'invalid') return channelFailure('审批决定格式非法，已拒绝');
  const decision = waited.value;
  if (!isPlainObject(decision)) {
    return channelFailure('审批决定格式非法，已拒绝');
  }
  if (decision.behavior === 'allow') {
    /** @type {{ behavior: 'allow', updatedInput?: object }} */
    const allow = { behavior: 'allow' };
    if (isPlainObject(decision.updatedInput)) allow.updatedInput = decision.updatedInput;
    return {
      content: [{ type: 'text', text: JSON.stringify(allow) }],
      isError: false,
    };
  }
  if (decision.behavior === 'deny') {
    const deny = {
      behavior: 'deny',
      message: typeof decision.message === 'string' && decision.message !== ''
        ? decision.message
        : '主任务拒绝了该权限请求',
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(deny) }],
      isError: false,
    };
  }
  return channelFailure('审批决定格式非法，已拒绝');
}
// @AI-End Ps4Dt 20261116 Claude Code

// @AI-Begin Ps5Eu 20261116 Claude Code
/**
 * 处理一条 JSON-RPC 消息。
 * @param {unknown} message 已解析的消息。
 * @returns {void}
 */
function handleMessage(message) {
  if (!isPlainObject(message)) return;
  const method = typeof message.method === 'string' ? message.method : '';
  if (method === '') return;
  // 通知一律不回包（initialize 之后 CLI 会发 notifications/initialized）。
  if (method.startsWith('notifications/')) return;
  const hasId = message.id !== undefined && message.id !== null;
  if (!hasId) return;
  const id = message.id;

  if (method === 'initialize') {
    writeResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_INFO.name, version: SERVER_INFO.version },
    });
    return;
  }
  if (method === 'ping') {
    writeResult(id, {});
    return;
  }
  if (method === 'tools/list') {
    writeResult(id, { tools: [APPROVE_TOOL] });
    return;
  }
  if (method === 'tools/call') {
    const params = isPlainObject(message.params) ? message.params : {};
    if (params.name !== 'approve') {
      writeError(id, -32602, '未知工具：' + String(params.name ?? ''));
      return;
    }
    const callArgs = isPlainObject(params.arguments) ? params.arguments : {};
    if (typeof callArgs.tool_name !== 'string' || callArgs.tool_name.trim() === '') {
      writeError(id, -32602, '缺少 tool_name');
      return;
    }
    approve(callArgs)
      .then((result) => writeResult(id, result))
      .catch((error) => writeResult(id, channelFailure('审批通道异常：' + messageOf(error))));
    return;
  }
  writeError(id, -32601, '未知方法：' + method);
}
// @AI-End Ps5Eu 20261116 Claude Code

// @AI-Begin Ps6Fv 20261116 Claude Code
let closing = false;

/**
 * stdin 关闭/进程被终止时清理定时器并退出（不留活动句柄）。
 * @returns {void}
 */
function shutdown() {
  if (closing) return;
  closing = true;
  for (const timer of activeTimers) clearTimeout(timer);
  activeTimers.clear();
  setImmediate(() => process.exit(0));
}

/** @type {string} 尚未组成完整行的输入缓冲。 */
let buffer = '';

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line === '') continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      writeError(null, -32700, 'JSON 解析失败：' + messageOf(error));
      continue;
    }
    handleMessage(message);
  }
});

process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// @AI-End Ps6Fv 20261116 Claude Code
