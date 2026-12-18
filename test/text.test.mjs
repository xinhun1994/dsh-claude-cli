// @AI-Begin Tx9Kz 20261113 DSH
/**
 * lib/text.js 单测：格式化工具与 `sameSessionId` 会话 id 匹配规则。
 *
 * 运行：node test/text.test.mjs
 */

import assert from 'node:assert/strict';

import { formatCost, formatDuration, oneLine, sameSessionId, truncate } from '../lib/text.js';

const tests = [];
/**
 * 注册一个用例。
 * @param {string} name 用例名。
 * @param {() => void | Promise<void>} fn 用例体。
 * @returns {void}
 */
function test(name, fn) {
  tests.push({ name, fn });
}

test('truncate 超长截断并带省略号，未超长原样返回', () => {
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 4), 'abc');
  assert.equal(truncate(null, 4), '');
});

test('oneLine 把换行压成空格', () => {
  assert.equal(oneLine('a\n b\r\nc'), 'a b c');
});

test('formatDuration / formatCost 的常用分支', () => {
  assert.equal(formatDuration(0), '0ms');
  assert.equal(formatDuration(95000), '1m35s');
  assert.equal(formatCost(0), '');
  assert.equal(formatCost(0.0546), '$0.0546');
});

test('sameSessionId：完全相同视为同一会话', () => {
  assert.equal(sameSessionId('a9607e7175df', 'a9607e7175df'), true);
});

test('sameSessionId：session- 前缀差异视为同一会话', () => {
  const uuid = 'd7e135de-f584-4ab7-a526-4817ce56c365';
  assert.equal(sameSessionId('session-' + uuid, uuid), true);
  assert.equal(sameSessionId(uuid, 'session-' + uuid), true);
  assert.equal(sameSessionId('session_' + uuid, uuid), true);
});

test('sameSessionId：截断前缀（≥8 位）视为同一会话', () => {
  const uuid = 'd7e135de-f584-4ab7-a526-4817ce56c365';
  assert.equal(sameSessionId(uuid, uuid.slice(0, 12)), true);
  assert.equal(sameSessionId(uuid.slice(0, 8), uuid), true);
});

test('sameSessionId：过短前缀、空值、不同会话都不匹配', () => {
  const uuid = 'd7e135de-f584-4ab7-a526-4817ce56c365';
  assert.equal(sameSessionId(uuid.slice(0, 7), uuid), false);
  assert.equal(sameSessionId('', uuid), false);
  assert.equal(sameSessionId(uuid, ''), false);
  assert.equal(sameSessionId(null, uuid), false);
  assert.equal(sameSessionId('11111111-aaaa', '22222222-bbbb'), false);
});

let passed = 0;
const failures = [];
for (const { name, fn } of tests) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, message: error?.message ?? String(error) });
    console.log('  FAIL ' + name + ' → ' + (error?.message ?? String(error)));
  }
}

if (failures.length > 0) {
  console.error('\ntext.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\ntext.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Tx9Kz 20261113 DSH
