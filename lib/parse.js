// @AI-Begin P1aR7 20261113 DSH
/**
 * `stream-json` NDJSON 解析与 CLI 事件翻译（CONTRACT §4）。
 *
 * 职责拆成两层，方便单测：
 * - `createLineParser`：把 stdout/stderr 的 chunk 流切成整行（处理跨 chunk 拆行、行缓冲上限）；
 * - `createEventTranslator`：把一行 JSON 翻译成契约规定的 11 种事件之一。
 *
 * 未知 CLI 事件类型静默丢弃；**解析失败绝不静默**——以 `notice`（level `warn`）暴露行首 200 字。
 *
 * @module dsh-claude-cli/lib/parse
 */

import { isPlainObject, messageOf, oneLine, safeString, truncate } from './text.js';
// @AI-End P1aR7 20261113 DSH

// @AI-Begin P2bS8 20261113 DSH
/** 契约 §4 规定的 11 种事件类型（顺序无意义，只用于校验与文档）。 */
export const EVENT_TYPES = Object.freeze([
  'status',
  'init',
  'thinking',
  'text',
  'tool_use',
  'tool_result',
  'notice',
  'permission',
  'result',
  'error',
  'log',
]);

/** 单行缓冲上限（字符数近似字节）：超出即丢弃该行并告警，避免病态输出吃满内存。 */
export const DEFAULT_MAX_LINE_CHARS = 1024 * 1024;

/** `thinking` 事件正文截断长度（契约 §4）。 */
const MAX_THINKING = 4000;

/** `text` 事件正文截断长度（契约 §4）。 */
const MAX_TEXT = 8000;

/** `tool_result` 事件正文截断长度（契约 §4）。 */
const MAX_TOOL_RESULT = 4000;

/** `log` 事件正文截断长度（契约 §4）。 */
const MAX_LOG = 4000;

/**
 * 把任意值安全转成非负整数（无效给 0）。
 * @param {unknown} value 原始值。
 * @returns {number} 非负整数。
 */
function toCount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/**
 * 取第一个非空字符串（`a ?? b` 的可读版本）。
 * @param {...unknown} values 候选值。
 * @returns {string} 第一个非空字符串，没有则空串。
 */
function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
}

/**
 * 创建整行切分器。
 *
 * @param {(line: string) => void} onLine 收到一行（已去掉 `\r`，空行不回调）。
 * @param {{ maxLineChars?: number, onOverflow?: (dropped: string) => void }} [options]
 *   `maxLineChars` 为单行缓冲上限；`onOverflow` 收到被丢弃片段（已截断）用于告警。
 * @returns {{ push: (chunk: string | Buffer) => void, flush: () => void, pending: () => string }}
 *   解析器；`flush` 释放结尾无换行的残留行（进程 close 时必须调用）。
 */
export function createLineParser(onLine, options = {}) {
  const sink = typeof onLine === 'function' ? onLine : () => {};
  const limit = Number.isFinite(options.maxLineChars) && options.maxLineChars > 0
    ? Math.floor(options.maxLineChars)
    : DEFAULT_MAX_LINE_CHARS;
  const onOverflow = typeof options.onOverflow === 'function' ? options.onOverflow : () => {};
  let buffer = '';

  /**
   * 交付一行（去掉行尾 `\r`，空行跳过）。
   * @param {string} raw 原始行。
   */
  function deliver(raw) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') return;
    try {
      sink(line);
    } catch (error) {
      // 消费方抛错不应打断整条管道：降级成「丢弃该行」并继续切分。
      onOverflow('消费行失败：' + messageOf(error));
    }
  }

  return {
    /**
     * 追加一块输出并切出所有完整行。
     * @param {string | Buffer} chunk 子进程输出片段。
     * @returns {void}
     */
    push(chunk) {
      const text = typeof chunk === 'string'
        ? chunk
        : Buffer.isBuffer(chunk)
          ? chunk.toString('utf8')
          : String(chunk ?? '');
      if (text === '') return;
      buffer += text;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        deliver(line);
        index = buffer.indexOf('\n');
      }
      if (buffer.length > limit) {
        const dropped = truncate(buffer, 200);
        buffer = '';
        onOverflow(dropped);
      }
    },

    /**
     * 释放结尾没有换行的残留行（进程结束时调用一次）。
     * @returns {void}
     */
    flush() {
      const rest = buffer;
      buffer = '';
      if (rest.trim() === '') return;
      deliver(rest);
    },

    /**
     * 读取尚未成行的残留内容（仅诊断/测试用）。
     * @returns {string} 残留文本。
     */
    pending() {
      return buffer;
    },
  };
}
// @AI-End P2bS8 20261113 DSH

// @AI-Begin P3cT9 20261113 DSH
/**
 * 生成 `tool_use.summary`：优先 `description` > `command` > `file_path` > `pattern` > JSON 前 80 字，
 * 压成一行后截断 120（CONTRACT §4）。
 *
 * @param {unknown} input 工具入参。
 * @returns {string} 一行摘要。
 */
export function summarizeToolInput(input) {
  if (!isPlainObject(input)) return '';
  const source = input;
  const direct = firstString(source.description, source.command, source.file_path, source.pattern);
  if (direct !== '') return oneLine(direct, 118);
  return oneLine(safeString(source).slice(0, 80), 118);
}

/**
 * 取 `tool_result` 块的文本内容（`content` 可能是字符串或内容块数组）。
 * @param {unknown} content `tool_result.content`。
 * @returns {string} 原文（未截断）。
 */
function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (isPlainObject(block) && typeof block.text === 'string') {
        parts.push(block.text);
      }
    }
    return parts.join('\n');
  }
  return safeString(content);
}
// @AI-End P3cT9 20261113 DSH

// @AI-Begin P4dU1 20261113 DSH
/**
 * 创建事件翻译器：一行 JSON → 零个或多个契约事件。
 *
 * @param {{
 *   emit: (type: string, payload?: object) => void,
 *   toolNameOf?: (toolId: string) => string | undefined,
 * }} options `emit` 是唯一出口；`toolNameOf` 可覆盖 toolId→工具名 的反查（缺省用内部映射）。
 * @returns {{ handleLine: (line: string) => void, translate: (value: unknown) => void, toolName: (toolId: string) => string, toolNames: Map<string, string> }}
 *   翻译器；`handleLine` 负责 JSON 解析失败告警，`translate` 供单测直接投喂对象。
 */
export function createEventTranslator(options = {}) {
  const emit = typeof options.emit === 'function' ? options.emit : () => {};
  const externalNameOf = typeof options.toolNameOf === 'function' ? options.toolNameOf : null;

  /** tool_use 的 id → 工具名（供 tool_result 反查，契约 §4）。 */
  const toolNames = new Map();

  /** 流式增量缓冲：content_block index → 已收到的文本（用于和最终 assistant 文本去重）。 */
  const streamBuffers = new Map();

  /**
   * 反查工具名：内部映射优先，其次外部回调，最后空串。
   * @param {string} toolId `tool_use_id`。
   * @returns {string} 工具名或空串。
   */
  function toolName(toolId) {
    const id = typeof toolId === 'string' ? toolId : '';
    if (id === '') return '';
    const known = toolNames.get(id);
    if (typeof known === 'string' && known !== '') return known;
    if (externalNameOf !== null) {
      try {
        const resolved = externalNameOf(id);
        if (typeof resolved === 'string' && resolved !== '') return resolved;
      } catch {
        // 外部回调失败不影响主流程
      }
    }
    return '';
  }

  /**
   * 翻译 `system` 家族事件。
   * @param {object} value CLI 事件对象。
   * @returns {void}
   */
  function translateSystem(value) {
    const subtype = firstString(value.subtype, value.type_extra);
    if (subtype === 'init') {
      const tools = Array.isArray(value.tools) ? value.tools.filter((item) => typeof item === 'string') : [];
      const rawServers = Array.isArray(value.mcp_servers) ? value.mcp_servers : [];
      const mcpServers = rawServers
        .filter((server) => isPlainObject(server))
        .map((server) => ({ name: firstString(server.name), status: firstString(server.status) }));
      emit('init', {
        sessionId: firstString(value.session_id, value.sessionId),
        cwd: firstString(value.cwd),
        model: firstString(value.model),
        permissionMode: firstString(value.permissionMode, value.permission_mode),
        toolCount: tools.length,
        tools,
        mcpServers,
      });
      return;
    }
    if (subtype === 'notification') {
      const level = value.level === 'error' ? 'error' : value.level === 'warn' ? 'warn' : 'info';
      const text = firstString(value.text, value.message, value.notification);
      const payload = { level, text: truncate(text === '' ? safeString(value) : text, 500) };
      if (typeof value.key === 'string' && value.key !== '') payload.key = value.key;
      emit('notice', payload);
      return;
    }
    if (subtype === 'permission_denied') {
      const payload = {
        toolName: firstString(value.tool_name, value.toolName),
        decision: 'denied',
        detail: truncate(firstString(value.message, value.reason, value.detail), 500),
      };
      const toolId = firstString(value.tool_use_id, value.toolUseId);
      if (toolId !== '') payload.toolId = toolId;
      emit('permission', payload);
    }
    // 其余 system 子类型静默丢弃（契约 §4）。
  }

  /**
   * 翻译 `assistant` 消息的 content 块。
   * @param {object} value CLI 事件对象。
   * @returns {void}
   */
  function translateAssistant(value) {
    const message = isPlainObject(value.message) ? value.message : {};
    const content = message.content;
    if (typeof content === 'string') {
      if (content !== '') emit('text', { text: truncate(content, MAX_TEXT) });
      return;
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!isPlainObject(block)) continue;
      if (block.type === 'thinking') {
        const text = firstString(block.thinking, block.text);
        if (text !== '') emit('thinking', { text: truncate(text, MAX_THINKING) });
        continue;
      }
      if (block.type === 'text') {
        const text = typeof block.text === 'string' ? block.text : '';
        if (text === '') continue;
        // 流式增量已经交付过同一段文本时不再重复（仅在 includePartialMessages 下发生）。
        let streamed = false;
        for (const [index, buffered] of streamBuffers) {
          if (buffered !== '' && (buffered === text || text.startsWith(buffered))) {
            streamBuffers.delete(index);
            streamed = true;
            break;
          }
        }
        if (streamed) continue;
        emit('text', { text: truncate(text, MAX_TEXT) });
        continue;
      }
      if (block.type === 'tool_use') {
        const toolId = firstString(block.id, block.tool_use_id);
        const name = firstString(block.name);
        if (toolId !== '' && name !== '') toolNames.set(toolId, name);
        emit('tool_use', {
          toolId,
          name,
          input: isPlainObject(block.input) ? block.input : {},
          summary: summarizeToolInput(block.input),
        });
      }
    }
  }

  /**
   * 翻译 `user` 消息里的 `tool_result` 块。
   * @param {object} value CLI 事件对象。
   * @returns {void}
   */
  function translateUser(value) {
    const message = isPlainObject(value.message) ? value.message : {};
    const content = message.content;
    const blocks = Array.isArray(content) ? content : [];
    for (const block of blocks) {
      if (!isPlainObject(block) || block.type !== 'tool_result') continue;
      const toolId = firstString(block.tool_use_id, block.toolUseId);
      const full = toolResultText(block.content);
      emit('tool_result', {
        toolId,
        name: toolName(toolId),
        isError: block.is_error === true,
        text: truncate(full, MAX_TOOL_RESULT),
        chars: full.length,
      });
    }
  }

  /**
   * 翻译 `result` 事件（任务最终结果，契约 §4）。
   * @param {object} value CLI 事件对象。
   * @returns {void}
   */
  function translateResult(value) {
    emit('result', {
      subtype: firstString(value.subtype),
      isError: value.is_error === true || value.isError === true,
      text: safeString(value.result),
      claudeSessionId: firstString(value.session_id, value.sessionId),
      durationMs: toCount(value.duration_ms),
      durationApiMs: toCount(value.duration_api_ms),
      costUsd: Number.isFinite(Number(value.total_cost_usd)) ? Number(value.total_cost_usd) : 0,
      numTurns: toCount(value.num_turns),
    });
  }

  /**
   * 翻译 `stream_event` 增量：只处理 `content_block_delta.text_delta`（契约 §4）。
   * @param {object} value CLI 事件对象。
   * @returns {void}
   */
  function translateStreamEvent(value) {
    const event = isPlainObject(value.event) ? value.event : value;
    if (firstString(event.type) !== 'content_block_delta') return;
    const delta = isPlainObject(event.delta) ? event.delta : {};
    if (firstString(delta.type) !== 'text_delta') return;
    const text = typeof delta.text === 'string' ? delta.text : '';
    if (text === '') return;
    const index = Number.isInteger(event.index) ? event.index : 0;
    streamBuffers.set(index, (streamBuffers.get(index) ?? '') + text);
    emit('text', { text: truncate(text, MAX_TEXT) });
  }

  /**
   * 翻译一个已解析的 CLI 事件对象。
   * @param {unknown} value CLI 事件对象。
   * @returns {void}
   */
  function translate(value) {
    if (!isPlainObject(value)) return;
    const type = firstString(value.type);
    if (type === 'system') {
      translateSystem(value);
      return;
    }
    if (type === 'assistant') {
      translateAssistant(value);
      return;
    }
    if (type === 'user') {
      translateUser(value);
      return;
    }
    if (type === 'result') {
      translateResult(value);
      return;
    }
    if (type === 'stream_event') {
      translateStreamEvent(value);
      return;
    }
    // 未知类型静默丢弃（契约 §4）。
  }

  return {
    /**
     * 处理一行 NDJSON：解析失败 → `notice`(warn) 暴露（禁止静默）。
     * @param {string} line 原始行。
     * @returns {void}
     */
    handleLine(line) {
      if (typeof line !== 'string' || line.trim() === '') return;
      let value;
      try {
        value = JSON.parse(line);
      } catch (error) {
        emit('notice', {
          level: 'warn',
          text: '无法解析 Claude Code 输出行：' + oneLine(line, 200) + '（' + messageOf(error) + '）',
        });
        return;
      }
      translate(value);
    },
    translate,
    toolName,
    toolNames,
  };
}
// @AI-End P4dU1 20261113 DSH
