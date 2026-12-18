// @AI-Begin Pt1Es 20261113 DSH
/**
 * lib/parse.js 单测：整行切分 + 11 种事件翻译。全部用内存假数据，不依赖真实 CLI / DSH。
 * 运行：node test/parse.test.mjs
 */

import assert from 'node:assert/strict';

import {
  createEventTranslator,
  createLineParser,
  DEFAULT_MAX_LINE_CHARS,
  EVENT_TYPES,
  summarizeToolInput,
} from '../lib/parse.js';

let passed = 0;
/** @type {{ name: string, message: string }[]} */
const failures = [];

/**
 * 跑一个同步用例并记账。
 * @param {string} name 用例名。
 * @param {() => void} fn 用例体。
 * @returns {void}
 */
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, message: error?.message ?? String(error) });
    console.log('  FAIL ' + name + ' → ' + (error?.message ?? String(error)));
  }
}

/**
 * 造一个收集事件的翻译器。
 * @returns {{ events: object[], translator: object }} 事件数组与翻译器。
 */
function harness() {
  const events = [];
  const translator = createEventTranslator({ emit: (type, payload) => events.push({ type, ...(payload ?? {}) }) });
  return { events, translator };
}

console.log('parse.test.mjs');

test('EVENT_TYPES 是契约规定的 11 种', () => {
  assert.equal(EVENT_TYPES.length, 11);
  assert.deepEqual(
    [...EVENT_TYPES].sort(),
    ['error', 'init', 'log', 'notice', 'permission', 'result', 'status', 'text', 'thinking', 'tool_result', 'tool_use'].sort(),
  );
});

test('createLineParser 跨 chunk 拆行', () => {
  const lines = [];
  const parser = createLineParser((line) => lines.push(line));
  parser.push('{"type":"a"}\n{"type"');
  parser.push(':"b"}\n{"ty');
  assert.deepEqual(lines, ['{"type":"a"}', '{"type":"b"}']);
  parser.push('pe":"c"}');
  parser.push('\n');
  assert.deepEqual(lines, ['{"type":"a"}', '{"type":"b"}', '{"type":"c"}']);
  assert.equal(parser.pending(), '');
});

test('createLineParser 处理 CRLF、空行与 Buffer', () => {
  const lines = [];
  const parser = createLineParser((line) => lines.push(line));
  parser.push(Buffer.from('one\r\n\r\n  \ntwo\r\n', 'utf8'));
  assert.deepEqual(lines, ['one', 'two']);
});

test('createLineParser flush 交付结尾残行', () => {
  const lines = [];
  const parser = createLineParser((line) => lines.push(line));
  parser.push('no-newline');
  assert.equal(parser.pending(), 'no-newline');
  parser.flush();
  assert.deepEqual(lines, ['no-newline']);
  parser.flush();
  assert.deepEqual(lines, ['no-newline'], 'flush 幂等');
});

test('createLineParser 超长行丢弃并回调 onOverflow', () => {
  const lines = [];
  const overflows = [];
  const parser = createLineParser((line) => lines.push(line), {
    maxLineChars: 16,
    onOverflow: (dropped) => overflows.push(dropped),
  });
  parser.push('x'.repeat(40));
  assert.equal(overflows.length, 1);
  assert.equal(parser.pending(), '');
  parser.push('ok\n');
  assert.deepEqual(lines, ['ok']);
});

test('system/init → init 事件（tools 计数与 mcpServers）', () => {
  const { events, translator } = harness();
  translator.translate({
    type: 'system',
    subtype: 'init',
    session_id: 'sid-1',
    cwd: 'D:/demo',
    model: 'claude-opus-5',
    permissionMode: 'acceptEdits',
    tools: ['Bash', 'Read'],
    mcp_servers: [{ name: 'kb', status: 'connected' }],
  });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    type: 'init',
    sessionId: 'sid-1',
    cwd: 'D:/demo',
    model: 'claude-opus-5',
    permissionMode: 'acceptEdits',
    toolCount: 2,
    tools: ['Bash', 'Read'],
    mcpServers: [{ name: 'kb', status: 'connected' }],
  });
});

test('assistant 的 thinking / text / tool_use', () => {
  const { events, translator } = harness();
  translator.translate({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: '先看看目录' },
        { type: 'text', text: '我来处理' },
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls -la' } },
      ],
    },
  });
  assert.deepEqual(events.map((event) => event.type), ['thinking', 'text', 'tool_use']);
  assert.equal(events[2].toolId, 'toolu_1');
  assert.equal(events[2].name, 'Bash');
  assert.equal(events[2].summary, 'ls -la');
});

test('user 的 tool_result 用 tool_use_id 反查工具名', () => {
  const { events, translator } = harness();
  translator.translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: {} }] } });
  translator.translate({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_9', is_error: true, content: 'not found' }] },
  });
  const result = events.find((event) => event.type === 'tool_result');
  assert.equal(result.name, 'Read');
  assert.equal(result.isError, true);
  assert.equal(result.text, 'not found');
  assert.equal(result.chars, 'not found'.length);
  assert.equal(result.toolId, 'toolu_9');
});

test('反查不到工具名时 tool_result.name 为空串', () => {
  const { events, translator } = harness();
  translator.translate({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'unknown', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }] },
  });
  assert.equal(events[0].name, '');
  assert.equal(events[0].text, 'a\nb');
});

test('result → result 事件字段映射', () => {
  const { events, translator } = harness();
  translator.translate({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '收到',
    session_id: 'sid-2',
    duration_ms: 1234,
    duration_api_ms: 900,
    total_cost_usd: 0.0123,
    num_turns: 3,
  });
  assert.deepEqual(events[0], {
    type: 'result',
    subtype: 'success',
    isError: false,
    text: '收到',
    claudeSessionId: 'sid-2',
    durationMs: 1234,
    durationApiMs: 900,
    costUsd: 0.0123,
    numTurns: 3,
  });
});

test('system/notification → notice；permission_denied → permission', () => {
  const { events, translator } = harness();
  translator.translate({ type: 'system', subtype: 'notification', level: 'warn', message: '额度快用完', key: 'quota' });
  translator.translate({
    type: 'system',
    subtype: 'permission_denied',
    tool_name: 'Bash',
    tool_use_id: 'toolu_2',
    message: '被策略拒绝',
  });
  assert.equal(events[0].type, 'notice');
  assert.equal(events[0].level, 'warn');
  assert.equal(events[0].key, 'quota');
  assert.equal(events[1].type, 'permission');
  assert.equal(events[1].toolName, 'Bash');
  assert.equal(events[1].toolId, 'toolu_2');
  assert.equal(events[1].decision, 'denied');
});

test('stream_event 的 text_delta → text，且与最终 assistant 文本去重', () => {
  const { events, translator } = harness();
  translator.translate({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '收' } } });
  translator.translate({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '到' } } });
  assert.deepEqual(events.map((event) => event.text), ['收', '到']);
  translator.translate({ type: 'assistant', message: { content: [{ type: 'text', text: '收到' }] } });
  assert.equal(events.length, 2, '已流式交付的整段文本不再重复');
});

test('未知事件类型静默丢弃', () => {
  const { events, translator } = harness();
  translator.translate({ type: 'tool_progress', tool: 'Bash' });
  translator.translate({ type: 'system', subtype: 'some_future_thing' });
  assert.equal(events.length, 0);
});

test('JSON 解析失败 → notice(warn) 并带行首 200 字', () => {
  const { events, translator } = harness();
  translator.handleLine('{not json at all');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'notice');
  assert.equal(events[0].level, 'warn');
  assert.match(events[0].text, /无法解析 Claude Code 输出行/);
  assert.match(events[0].text, /not json at all/);
});

test('thinking/text/tool_result 超长截断', () => {
  const { events, translator } = harness();
  translator.translate({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'x'.repeat(5000) }] } });
  translator.translate({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(9000) }] } });
  translator.translate({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'z'.repeat(5000) }] } });
  assert.equal(events[0].text.length, 4000);
  assert.equal(events[1].text.length, 8000);
  assert.equal(events[2].text.length, 4000);
  assert.equal(events[2].chars, 5000, 'chars 记录截断前长度');
});

test('summarizeToolInput 优先级 description > command > file_path > pattern > JSON', () => {
  assert.equal(summarizeToolInput({ description: '说明', command: 'ls', file_path: 'a' }), '说明');
  assert.equal(summarizeToolInput({ command: 'ls -la', file_path: 'a' }), 'ls -la');
  assert.equal(summarizeToolInput({ file_path: 'src/a.js' }), 'src/a.js');
  assert.equal(summarizeToolInput({ pattern: 'TODO' }), 'TODO');
  assert.match(summarizeToolInput({ foo: 'bar' }), /foo/);
  assert.equal(summarizeToolInput(undefined), '');
});

test('DEFAULT_MAX_LINE_CHARS 为正数', () => {
  assert.ok(DEFAULT_MAX_LINE_CHARS >= 1024 * 1024);
});

if (failures.length > 0) {
  console.error('\nparse.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\nparse.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Pt1Es 20261113 DSH
