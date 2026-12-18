// @AI-Begin Br5Kx 20261117 Claude Code
/**
 * lib/tool.js 宿主 jobs 桥接（`startHostBridge`）单测。
 *
 * 用假 `dshJobs` + 假子进程（`spawnImpl` 注入）覆盖桥接契约：
 * start 入参、text 转发不重复、宿主 cancel → registry.kill、done 结果、以及宿主缺失/启动失败时的降级。
 * 不依赖真实 claude，也不依赖 DSH。
 *
 * 运行：node test/bridge.test.mjs
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { createJobRegistry, normalizeConfig } from '../lib/jobs.js';
import { createClaudeCliTool } from '../lib/tool.js';

const WORK_DIR = mkdtempSync(path.join(os.tmpdir(), 'dsh-claude-cli-bridge-'));
const SESSION_ID = 'sess-bridge-1';

/** @type {{ name: string, message: string }[]} */
const failures = [];
let passed = 0;

/**
 * 假子进程：stdout/stderr 用 PassThrough，kill 后异步 close。
 */
class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.pid = undefined;
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
  }

  /**
   * 模拟终止：异步触发 exit/close。
   * @param {string} [signal] 信号名。
   * @returns {boolean} 固定 true。
   */
  kill(signal = 'SIGTERM') {
    this.killed = true;
    setImmediate(() => {
      this.emit('exit', null, signal);
      this.emit('close', null, signal);
    });
    return true;
  }
}

/**
 * 假宿主 jobs 服务：同步执行 `run(handle)` 并记录 handle 与任务对象。
 *
 * @param {{ throwOnStart?: boolean }} [options] 是否在 start 时抛错。
 * @returns {{ dshJobs: object, starts: object[] }} 假服务与调用记录。
 */
function makeDshJobs(options = {}) {
  const starts = [];
  const dshJobs = {
    start(request) {
      if (options.throwOnStart === true) throw new Error('宿主 jobs 不可用');
      const appends = [];
      const progresses = [];
      const handle = {
        append(text) {
          appends.push(String(text));
        },
        updateProgress(text) {
          progresses.push(String(text));
        },
      };
      const task = request.run(handle);
      starts.push({ request, handle, appends, progresses, task });
      return task;
    },
  };
  return { dshJobs, starts };
}

/**
 * 造一个工具实例：registry 的 spawn 换成假子进程，claudePath 指向 node 自身。
 *
 * @param {{ dshJobs?: object }} [options] 宿主 jobs 服务（可缺失）。
 * @returns {{ registry: object, tool: object, started: object[], spawns: object[], warns: string[] }} 测试夹具。
 */
function makeHarness(options = {}) {
  const spawns = [];
  const warns = [];
  const logger = {
    warn(message) {
      warns.push(String(message));
    },
    debug() {},
  };
  const rawConfig = { claudePath: process.execPath, timeoutMs: 5000 };
  const registry = createJobRegistry({
    config: rawConfig,
    logger,
    spawnImpl: (command, argv, spawnOptions) => {
      const child = new FakeChild();
      spawns.push({ child, command, argv, spawnOptions });
      return child;
    },
  });

  // 记录 startJob 的返回值，测试里拿到 job / done。
  const started = [];
  const rawStartJob = registry.startJob;
  registry.startJob = (request) => {
    const result = rawStartJob(request);
    started.push(result);
    return result;
  };

  const tool = createClaudeCliTool({
    registry,
    config: normalizeConfig(rawConfig, null),
    logger,
    dshJobs: options.dshJobs,
  });
  return { registry, tool, started, spawns, warns };
}

/** 工具执行上下文：带 live 会话 id。 */
function makeExec(sessionId = SESSION_ID) {
  return { agent: { session: { id: sessionId, cwd: WORK_DIR } } };
}

/**
 * 起一次前台委派（不等待结束），并驱动假子进程进入 running。
 *
 * @param {object} harness 测试夹具。
 * @param {object} [args] 工具入参覆盖。
 * @returns {{ pending: Promise<object>, job: object, child: FakeChild, done: Promise<object> }} 委派上下文。
 */
function startDelegation(harness, args = {}) {
  const pending = harness.tool.execute({ task: '整理仓库说明', ...args }, makeExec());
  const { job, done } = harness.started[harness.started.length - 1];
  const child = harness.spawns[harness.spawns.length - 1].child;
  child.emit('spawn');
  return { pending, job, child, done };
}

/**
 * 写入若干行 NDJSON。
 * @param {FakeChild} child 假子进程。
 * @param {object[]} lines CLI 事件对象。
 * @returns {void}
 */
function emitLines(child, lines) {
  child.stdout.write(lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

/**
 * 结束假子进程（异步触发 exit/close）。
 * @param {FakeChild} child 假子进程。
 * @param {number} [code] 退出码。
 * @returns {void}
 */
function closeChild(child, code = 0) {
  child.stdout.end();
  child.stderr.end();
  setImmediate(() => {
    child.emit('exit', code, null);
    child.emit('close', code, null);
  });
}

/**
 * 等待 Promise，超时即失败。
 * @param {Promise<unknown>} promise 待等待的 Promise。
 * @param {number} ms 超时毫秒。
 * @param {string} label 用例名。
 * @returns {Promise<any>} 结果。
 */
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      // 保持引用（不 unref）：否则被测任务的 timer 都是 unref 时，事件循环会先退出
      setTimeout(() => reject(new Error(label + ' 超时未结束')), ms);
    }),
  ]);
}

/**
 * 统计子串出现次数。
 * @param {string} haystack 原文。
 * @param {string} needle 子串。
 * @returns {number} 出现次数。
 */
function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** 登记一个用例（异步）。 */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

console.log('bridge.test.mjs');

test('传入 dshJobs 时按契约调用 start（kind/owner/label）', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const task = '修复登录流程\n并补充回归测试' + ' 细节'.repeat(50);
  const { pending, child } = startDelegation(harness, { task });

  assert.equal(starts.length, 1, '应调用一次 dshJobs.start');
  const { request } = starts[0];
  assert.equal(request.kind, 'claude-cli');
  assert.equal(request.owner, SESSION_ID);
  assert.equal(typeof request.run, 'function');
  assert.equal(request.label, harness.started[0].job.label, 'label 取任务摘要');
  assert.ok(request.label.length > 0);
  assert.ok(request.label.length <= 60, 'label 不超过 60 字符，实际 ' + request.label.length);
  assert.ok(!/[\r\n]/.test(request.label), 'label 必须是单行');

  closeChild(child);
  await withTimeout(pending, 4000, '委派');
});

test('text 事件转发给 handle.append，result 不造成重复', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const { pending, child } = startDelegation(harness);

  emitLines(child, [
    { type: 'assistant', message: { content: [{ type: 'text', text: '第一段' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '在岗' }] } },
    {
      type: 'result',
      subtype: 'success',
      result: '在岗',
      session_id: 'claude-sess-1',
      total_cost_usd: 0.0123,
      num_turns: 2,
      duration_ms: 1500,
    },
  ]);
  closeChild(child);

  await withTimeout(pending, 4000, '委派');
  await withTimeout(starts[0].task.done, 4000, '桥接 done');

  const joined = starts[0].appends.join('');
  assert.ok(joined.includes('第一段'), 'text 事件应转发给宿主，实际：' + JSON.stringify(joined));
  assert.ok(joined.includes('在岗'), '最后一段 text 应转发给宿主');
  assert.equal(countOf(joined, '在岗'), 1, 'result 与最后一段 text 相同，只能出现一次，实际：' + JSON.stringify(joined));
});

test('宿主 cancel(reason) 会取消 registry 里的同一任务', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const { pending, job, child } = startDelegation(harness);
  assert.equal(child.killed, false, '尚未取消');

  const cancelResult = starts[0].task.cancel('宿主侧不再需要');
  assert.deepEqual(cancelResult, { ok: true, cancelled: true, status: 'killed' });

  await withTimeout(pending, 4000, '委派');
  assert.equal(harness.registry.getJob(job.id).status, 'killed', '任务终态应为 killed');
  assert.equal(child.killed, true, '子进程应被终止');
  const bridgeResult = await withTimeout(starts[0].task.done, 4000, '桥接 done');
  assert.equal(bridgeResult.status, 'killed');
});

test('任务正常结束时桥接 done 返回 {status:completed, result}', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const { pending, child } = startDelegation(harness);

  // 本用例构造成「没有 text 事件」：只有 result，此时 done 才需要带 result 兜底。
  emitLines(child, [
    {
      type: 'result',
      subtype: 'success',
      result: '最终结果',
      session_id: 'claude-sess-2',
      total_cost_usd: 0.02,
      num_turns: 3,
      duration_ms: 2000,
    },
  ]);
  closeChild(child);

  const output = await withTimeout(pending, 4000, '委派');
  assert.match(output.text, /status: completed/);

  const bridgeResult = await withTimeout(starts[0].task.done, 4000, '桥接 done');
  assert.deepEqual(bridgeResult, { status: 'completed', result: '最终结果' });
});

// @AI-Begin Bw6Yc 20261117 Claude Code
test('已转发过 text 时桥接 done 不带 result（宿主不重复展示）', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const { pending, child } = startDelegation(harness);

  emitLines(child, [
    { type: 'assistant', message: { content: [{ type: 'text', text: '甲乙丙' }] } },
    {
      type: 'result',
      subtype: 'success',
      result: '甲乙丙',
      session_id: 'claude-sess-5',
      total_cost_usd: 0.01,
      num_turns: 2,
      duration_ms: 1200,
    },
  ]);
  closeChild(child);

  await withTimeout(pending, 4000, '委派');
  const bridgeResult = await withTimeout(starts[0].task.done, 4000, '桥接 done');

  const joined = starts[0].appends.join('');
  assert.equal(countOf(joined, '甲乙丙'), 1, 'text 只转发一次，实际：' + JSON.stringify(joined));
  assert.equal('result' in bridgeResult, false, '已转发 text 时 done 不应再带 result，实际：' + JSON.stringify(bridgeResult));
  assert.deepEqual(bridgeResult, { status: 'completed' });
});

test('全程没有 text 事件时桥接 done 仍带 result', async () => {
  const { dshJobs, starts } = makeDshJobs();
  const harness = makeHarness({ dshJobs });
  const { pending, child } = startDelegation(harness);

  emitLines(child, [
    {
      type: 'result',
      subtype: 'success',
      result: '纯结果',
      session_id: 'claude-sess-6',
      total_cost_usd: 0.01,
      num_turns: 1,
      duration_ms: 900,
    },
  ]);
  closeChild(child);

  await withTimeout(pending, 4000, '委派');
  const bridgeResult = await withTimeout(starts[0].task.done, 4000, '桥接 done');

  assert.equal(starts[0].appends.length, 0, '没有 text 事件时不应 append，实际：' + JSON.stringify(starts[0].appends));
  assert.deepEqual(bridgeResult, { status: 'completed', result: '纯结果' });
});
// @AI-End Bw6Yc 20261117 Claude Code

test('dshJobs 缺失时委派照常完成', async () => {
  const harness = makeHarness();
  const { pending, job, child } = startDelegation(harness);

  emitLines(child, [
    {
      type: 'result',
      subtype: 'success',
      result: '没有宿主也要能跑',
      session_id: 'claude-sess-3',
      total_cost_usd: 0,
      num_turns: 1,
      duration_ms: 800,
    },
  ]);
  closeChild(child);

  const output = await withTimeout(pending, 4000, '委派');
  assert.match(output.text, /没有宿主也要能跑/);
  assert.match(output.text, /status: completed/);
  assert.equal(harness.registry.getJob(job.id).status, 'completed');
  assert.equal(
    harness.warns.filter((message) => message.includes('桥接宿主任务失败')).length,
    0,
    '没有 dshJobs 时不应产生桥接告警',
  );
});

test('dshJobs.start 抛错时委派照常完成并告警', async () => {
  const { dshJobs, starts } = makeDshJobs({ throwOnStart: true });
  const harness = makeHarness({ dshJobs });
  const { pending, job, child } = startDelegation(harness);

  assert.equal(starts.length, 0, 'start 抛错时没有可用的宿主任务');
  emitLines(child, [
    {
      type: 'result',
      subtype: 'success',
      result: '宿主故障不影响委派',
      session_id: 'claude-sess-4',
      total_cost_usd: 0,
      num_turns: 1,
      duration_ms: 700,
    },
  ]);
  closeChild(child);

  const output = await withTimeout(pending, 4000, '委派');
  assert.match(output.text, /宿主故障不影响委派/);
  assert.match(output.text, /status: completed/);
  assert.equal(harness.registry.getJob(job.id).status, 'completed');
  assert.ok(
    harness.warns.some((message) => message.includes('注册宿主任务失败（委派继续）')),
    '应记录桥接启动失败告警，实际：' + JSON.stringify(harness.warns),
  );
});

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

rmSync(WORK_DIR, { recursive: true, force: true });

if (failures.length > 0) {
  console.error('\nbridge.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\nbridge.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Br5Kx 20261117 Claude Code
