// @AI-Begin Jb2Es 20261113 DSH
/**
 * lib/jobs.js 单测：配置归一化、argv 拼装、子进程生命周期（成功/失败/取消/超时/环形缓冲/maxJobs）。
 *
 * 用假子进程（PassThrough + EventEmitter）替代真实 claude，`spawnImpl` 注入；不依赖 DSH。
 * 运行：node test/jobs.test.mjs
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
// @AI-Begin Jt4Qw 20261116 Claude Code
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
// @AI-End Jt4Qw 20261116 Claude Code
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  buildClaudeArgv,
  // @AI-Begin Jt5Rx 20261116 Claude Code
  buildRelayMcpConfig,
  relayDirFor,
  // @AI-End Jt5Rx 20261116 Claude Code
  createJobRegistry,
  DEFAULT_CONFIG,
  normalizeConfig,
  publicConfig,
} from '../lib/jobs.js';
// @AI-Begin Ms6Of 20261203 Claude Code
import { buildResultText } from '../lib/tool.js';
// @AI-End Ms6Of 20261203 Claude Code

const WORK_DIR = mkdtempSync(path.join(os.tmpdir(), 'dsh-claude-cli-jobs-'));
const PLUGIN_ID = 'dsh-claude-cli';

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
 * 造一个 registry：spawn 换成假子进程，claudePath 指向 node 自身（保证探测 found）。
 * @param {object} [config] 配置覆盖。
 * @returns {{ registry: object, spawns: object[], warns: string[] }} registry 与记录。
 */
function makeRegistry(config = {}) {
  const spawns = [];
  const warns = [];
  const logger = { warn: (message) => warns.push(String(message)) };
  const registry = createJobRegistry({
    config: { claudePath: process.execPath, ...config },
    logger,
    spawnImpl: (command, argv, options) => {
      const child = new FakeChild();
      spawns.push({ child, command, argv, options });
      return child;
    },
  });
  return { registry, spawns, warns };
}

/**
 * 让假子进程输出若干行后正常结束。
 * @param {FakeChild} child 假子进程。
 * @param {{ lines?: (string | object)[], code?: number, signal?: string | null, stderr?: string[] }} [options] 输出与退出信息。
 * @returns {void}
 */
function finish(child, options = {}) {
  const lines = options.lines ?? [];
  const code = options.code ?? 0;
  const signal = options.signal ?? null;
  const stderr = options.stderr ?? [];
  if (stderr.length > 0) child.stderr.write(stderr.join('\n') + '\n');
  if (lines.length > 0) {
    child.stdout.write(lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join(''));
  }
  child.stdout.end();
  child.stderr.end();
  setImmediate(() => {
    child.emit('exit', code, signal);
    child.emit('close', code, signal);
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
 * 起一个任务并等它结束。
 * @param {object} registry 注册表。
 * @param {object} args 入参。
 * @param {(child: FakeChild, job: object) => void} drive 驱动假子进程。
 * @returns {Promise<{ summary: object, job: object }>} 结果。
 */
async function runJob(registry, args, drive, owner = '') {
  const { cwd: jobCwd = WORK_DIR, ...rest } = args;
  // @AI-Begin Jr3uP 20261113 DSH
  const { job, done } = registry.startJob({
    args: { timeoutMs: 5000, ...rest },
    cwd: jobCwd,
    ownerSessionId: owner,
  });
  // @AI-End Jr3uP 20261113 DSH
  const child = job.child;
  child.emit('spawn');
  drive(child, job);
  const summary = await withTimeout(done, 4000, '任务');
  return { summary, job };
}

// @AI-Begin Jt6Sy 20261116 Claude Code
/**
 * 轮询等待条件成立。
 * @param {() => unknown} check 条件函数。
 * @param {number} ms 超时毫秒数。
 * @param {string} label 用例名。
 * @returns {Promise<any>} 条件成立时的返回值。
 */
function waitUntil(check, ms, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value;
      try {
        value = check();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - started > ms) {
        reject(new Error(label + ' 超时未满足条件'));
        return;
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}
// @AI-End Jt6Sy 20261116 Claude Code
/** 登记一个用例（异步）。 */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

console.log('jobs.test.mjs');

test('normalizeConfig 无配置时等于默认值', () => {
  assert.deepEqual(normalizeConfig(undefined, null), { ...DEFAULT_CONFIG });
});

// @AI-Begin Nt1Pg 20261203 Claude Code
test('normalizeConfig 默认不限制超时（timeoutMs === 0）', () => {
  const config = normalizeConfig(undefined, null);
  assert.equal(DEFAULT_CONFIG.timeoutMs, 0);
  assert.equal(config.timeoutMs, 0);
  assert.equal(config.warnTimeoutMs, DEFAULT_CONFIG.warnTimeoutMs);
  assert.equal(config.warnIntervalMs, DEFAULT_CONFIG.warnIntervalMs);
});
// @AI-End Nt1Pg 20261203 Claude Code

test('normalizeConfig 非法值回落默认并 warn', () => {
  const warns = [];
  const logger = { warn: (message) => warns.push(message) };
  const config = normalizeConfig(
    {
      effort: 'turbo',
      permissionMode: 'whatever',
      permissionPrompts: 'maybe',
      timeoutMs: -5,
      maxJobs: 'x',
      allowedTools: ['Bash', 3, ''],
      includePartialMessages: 'yes',
      claudePath: 42,
    },
    logger,
  );
  assert.equal(config.effort, DEFAULT_CONFIG.effort);
  assert.equal(config.permissionMode, DEFAULT_CONFIG.permissionMode);
  assert.equal(config.permissionPrompts, DEFAULT_CONFIG.permissionPrompts);
  assert.equal(config.timeoutMs, DEFAULT_CONFIG.timeoutMs);
  assert.equal(config.maxJobs, DEFAULT_CONFIG.maxJobs);
  assert.deepEqual(config.allowedTools, ['Bash']);
  assert.equal(config.includePartialMessages, DEFAULT_CONFIG.includePartialMessages);
  assert.equal(config.claudePath, DEFAULT_CONFIG.claudePath);
  assert.ok(warns.length >= 6, '每条非法配置都应 warn，实际 ' + warns.length);
  assert.ok(warns.every((message) => message.startsWith('[dsh-claude-cli]')));
});

// @AI-Begin Xk20tT 20261217 Claude Code
test('normalizeConfig 校验并归一化 trustedAddresses（非法项丢弃且不抛错）', () => {
  assert.deepEqual(DEFAULT_CONFIG.trustedAddresses, []);
  assert.deepEqual(normalizeConfig(undefined, null).trustedAddresses, []);

  const warns = [];
  const logger = { warn: (message) => warns.push(message) };
  const config = normalizeConfig({
    trustedAddresses: [
      ' 100.73.254.60 ',
      '100.64.0.0/10',
      'FD7A:115C:A1E0::1',
      '::ffff:192.168.1.9',
      '',
      'not-an-ip',
      '192.168.31.0/33',
      42,
      null,
    ],
  }, logger);
  assert.deepEqual(config.trustedAddresses, [
    '100.73.254.60',
    '100.64.0.0/10',
    'fd7a:115c:a1e0::1',
    '192.168.1.9',
  ]);
  assert.ok(warns.length >= 5, '非法项应逐条告警，实际 ' + warns.length);

  const notArrayWarns = [];
  const notArray = normalizeConfig(
    { trustedAddresses: '100.73.254.60' },
    { warn: (message) => notArrayWarns.push(message) },
  );
  assert.deepEqual(notArray.trustedAddresses, []);
  assert.ok(notArrayWarns.length >= 1);

  // 不与 DEFAULT_CONFIG 共享数组引用
  const custom = normalizeConfig({ trustedAddresses: ['100.73.254.60'] }, null);
  custom.trustedAddresses.push('10.0.0.1');
  assert.deepEqual(DEFAULT_CONFIG.trustedAddresses, []);
});
// @AI-End Xk20tT 20261217 Claude Code

test('normalizeConfig 非对象 config 不抛错', () => {
  const warns = [];
  const config = normalizeConfig('nope', { warn: (message) => warns.push(message) });
  // @AI-Begin Qz5Lw 20261116 Claude Code
  assert.equal(config.permissionMode, 'bypassPermissions');
  // @AI-End Qz5Lw 20261116 Claude Code
  assert.ok(warns.length >= 1);
});

// @AI-Begin Jt7Tz 20261116 Claude Code
test('publicConfig 只含契约的 10 个字段', () => {
// @AI-End Jt7Tz 20261116 Claude Code
  const view = publicConfig(normalizeConfig({}, null));
  assert.deepEqual(Object.keys(view), [
    'model',
    'effort',
    'permissionMode',
    'permissionPrompts',
    // @AI-Begin Jt8Ua 20261116 Claude Code
    'permissionRelay',
    // @AI-End Jt8Ua 20261116 Claude Code
    'timeoutMs',
    'warnTimeoutMs',
    'warnIntervalMs',
    'includePartialMessages',
    'pollMs',
  ]);
});

test('buildClaudeArgv 全量参数与顺序', () => {
  const argv = buildClaudeArgv({
    task: '做点事',
    model: 'claude-opus-5',
    effort: 'high',
    permissionMode: 'acceptEdits',
    permissionPrompts: 'none',
    allowedTools: ['Bash', 'Read'],
    disallowedTools: ['Write'],
    appendSystemPrompt: 'sys',
    maxBudgetUsd: 1.5,
    includePartialMessages: true,
    resume: 'sid-1',
  });
  assert.deepEqual(argv, [
    '-p', '做点事',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', 'claude-opus-5',
    '--effort', 'high',
    '--permission-mode', 'acceptEdits',
    '--permission-prompts', 'none',
    '--allowedTools', 'Bash,Read',
    '--disallowedTools', 'Write',
    '--append-system-prompt', 'sys',
    '--max-budget-usd', '1.5',
    '--include-partial-messages',
    '--resume', 'sid-1',
  ]);
});

test('buildClaudeArgv 最小集 + resume=latest → --continue', () => {
  assert.deepEqual(buildClaudeArgv({ task: 'x' }), ['-p', 'x', '--output-format', 'stream-json', '--verbose']);
  assert.deepEqual(buildClaudeArgv({ task: 'x', resume: 'latest' }).slice(-1), ['--continue']);
  assert.ok(!buildClaudeArgv({ task: 'x', resume: '' }).includes('--continue'));
  assert.ok(!buildClaudeArgv({ task: 'x', maxBudgetUsd: 0 }).includes('--max-budget-usd'), '0 表示不限制');
  assert.ok(!buildClaudeArgv({ task: 'x' }).includes('--add-dir'), 'cwd 用 spawn 的 cwd，不用 --add-dir');
});

// @AI-Begin Jt9Vb 20261116 Claude Code
test('buildClaudeArgv relay 开启时追加 MCP 审批参数', () => {
  const argv = buildClaudeArgv({
    task: 'x',
    permissionRelay: true,
    mcpConfigPath: 'C:/tmp/relay/mcp.json',
    permissionPrompts: 'none',
  });
  const prompts = argv.indexOf('--permission-prompts');
  assert.equal(argv[prompts + 1], 'host', 'relay 开启时强制 host');
  const promptTool = argv.indexOf('--permission-prompt-tool');
  assert.equal(argv[promptTool + 1], 'mcp__dsh_perm__approve');
  const mcpConfig = argv.indexOf('--mcp-config');
  assert.equal(argv[mcpConfig + 1], 'C:/tmp/relay/mcp.json');
  assert.equal(argv.filter((item) => item === '--permission-prompts').length, 1, '不重复追加');
  assert.ok(!argv.includes('--strict-mcp-config'), '不能屏蔽用户自己的 MCP');
});

test('relayDirFor 与 buildRelayMcpConfig 结构', () => {
  const dir = relayDirFor('job_1a2b3c4d');
  assert.ok(path.isAbsolute(dir));
  assert.ok(dir.endsWith(path.join('dsh-cccli-relay', 'job_1a2b3c4d')));
  const config = buildRelayMcpConfig({
    jobId: 'job_1a2b3c4d',
    scriptPath: 'C:/x/perm-server.mjs',
    relayDir: dir,
  });
  assert.deepEqual(config, {
    mcpServers: {
      dsh_perm: {
        command: process.execPath,
        args: ['C:/x/perm-server.mjs'],
        env: { CCCLI_RELAY_DIR: dir },
      },
    },
  });
  const byJob = buildRelayMcpConfig({ jobId: 'job_1a2b3c4d' });
  assert.equal(byJob.mcpServers.dsh_perm.env.CCCLI_RELAY_DIR, dir);
  assert.ok(byJob.mcpServers.dsh_perm.args[0].endsWith('perm-server.mjs'));
});
// @AI-End Jt9Vb 20261116 Claude Code

// @AI-Begin Jt4Ad 20261116 Claude Code
test('成功链路：status/init/text/result + JobSummary 字段齐全', async () => {
// @AI-End Jt4Ad 20261116 Claude Code
  const { registry } = makeRegistry();
  const { summary, job } = await runJob(registry, { task: '只回复两个字：收到' }, (child) => {
    finish(child, {
      code: 0,
      lines: [
        { type: 'system', subtype: 'init', session_id: 'sid-x', cwd: WORK_DIR, model: 'claude-sonnet-4', tools: ['Bash'] },
        { type: 'assistant', message: { content: [{ type: 'text', text: '收到' }] } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] } },
        { type: 'result', subtype: 'success', is_error: false, result: '收到', session_id: 'sid-x', duration_ms: 1200, duration_api_ms: 900, total_cost_usd: 0.0123, num_turns: 1 },
      ],
    });
  });

  assert.deepEqual(Object.keys(summary), [
    // @AI-Begin Jr7yT 20261113 DSH
    'id', 'sessionId', 'label', 'task', 'cwd', 'model', 'permissionMode', 'status', 'claudeSessionId',
    'startedAt', 'finishedAt', 'exitCode', 'costUsd', 'numTurns', 'durationMs', 'error',
    'eventCount', 'lastSeq', 'hasResult',
    // @AI-Begin Jt1Wc 20261116 Claude Code
    'pendingPermission',
    // @AI-End Jt1Wc 20261116 Claude Code
    // @AI-End Jr7yT 20261113 DSH
  ]);
  assert.equal(summary.status, 'completed');
  // @AI-Begin Jt2Xd 20261116 Claude Code
  assert.equal(summary.pendingPermission, null, '没有待审批请求时为 null');
  // @AI-End Jt2Xd 20261116 Claude Code
  assert.equal(summary.hasResult, true);
  assert.equal(summary.costUsd, 0.0123);
  assert.equal(summary.numTurns, 1);
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.claudeSessionId, 'sid-x');
  assert.equal(summary.model, 'claude-sonnet-4', 'init 上报的模型覆盖默认值');
  assert.equal(summary.error, '');
  assert.match(summary.id, /^job_[0-9a-f]{8}$/);
  assert.equal(summary.label, '只回复两个字：收到');
  assert.ok(summary.finishedAt >= summary.startedAt);
  assert.equal(summary.durationMs, 1200);
  assert.equal(summary.eventCount, job.lastSeq, '事件未超上限时 eventCount = lastSeq');

  const types = job.events.map((event) => event.type);
  for (const expected of ['status', 'init', 'text', 'tool_use', 'result']) {
    assert.ok(types.includes(expected), '缺少事件 ' + expected + '，实际 ' + types.join(','));
  }
  const seqs = job.events.map((event) => event.seq);
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1), 'seq 从 1 单调递增');
  assert.equal(job.events[0].status, 'starting');
  assert.equal(job.resultText, '收到');
  assert.equal(job.toolCounts.get('Bash'), 1);
  assert.equal(registry.stats().running, 0);
  assert.equal(registry.stats().total, 1);
});

test('事件环形缓冲：超上限丢最旧并推进 baseSeq', async () => {
  const { registry } = makeRegistry({ eventLimit: 5 });
  const { job } = await runJob(registry, { task: 'x' }, (child) => {
    const lines = [];
    for (let index = 0; index < 8; index += 1) {
      lines.push({ type: 'assistant', message: { content: [{ type: 'text', text: 't' + index }] } });
    }
    finish(child, { code: 0, lines });
  });
  assert.equal(job.events.length, 5);
  assert.equal(job.lastSeq, job.baseSeq + job.events.length, 'baseSeq 是当前缓冲下界');
  assert.equal(job.events[0].seq, job.baseSeq + 1);
  const slice = registry.jobEvents(job, 0, 100);
  assert.equal(slice.truncated, true);
  assert.equal(slice.events.length, 5);
  assert.equal(slice.next, job.lastSeq);
  const tail = registry.jobEvents(job, job.lastSeq - 1, 100);
  assert.equal(tail.truncated, false);
  assert.equal(tail.events.length, 1);
  assert.equal(tail.events[0].seq, job.lastSeq);
});

test('jobEvents 无事件时 next 原样回传 after', () => {
  const { registry } = makeRegistry();
  const slice = registry.jobEvents(null, 7, 100);
  assert.deepEqual(slice, { events: [], next: 7, truncated: false });
});

test('取消运行中任务 → status killed', async () => {
  const { registry } = makeRegistry();
  const { job, done } = registry.startJob({ args: { task: 'x', timeoutMs: 5000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const cancel = registry.cancelJob(job.id);
  assert.deepEqual(cancel, { ok: true, cancelled: true, status: 'killed' });
  const summary = await withTimeout(done, 4000, '取消任务');
  assert.equal(summary.status, 'killed');
  assert.equal(registry.cancelJob(job.id).cancelled, false, '已结束任务不可再取消');
  assert.equal(registry.cancelJob(job.id).status, 'killed');
});

test('取消已结束任务 → cancelled:false，不存在 → 404 依据', async () => {
  const { registry } = makeRegistry();
  const { job } = await runJob(registry, { task: 'x' }, (child) => finish(child, { code: 0, lines: [] }));
  assert.deepEqual(registry.cancelJob(job.id), { ok: true, cancelled: false, status: 'completed' });
  assert.deepEqual(registry.cancelJob('job_00000000'), { ok: false, reason: 'not-found' });
});

test('硬超时 → status timeout + 中文 error', async () => {
  const { registry } = makeRegistry({ timeoutMs: 30 });
  const { job, done } = registry.startJob({ args: { task: 'x' }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const summary = await withTimeout(done, 4000, '超时任务');
  assert.equal(summary.status, 'timeout');
  assert.match(summary.error, /超时/);
  assert.equal(job.timedOut, true);
  assert.equal(job.child.killed, true);
});

// @AI-Begin Ou8Qh 20261203 Claude Code
test('显式 timeoutMs: 0 覆盖配置且不会被超时终止', async () => {
  // 配置里给了 30ms，但入参显式 0 必须真正生效（0 = 不限制）
  const { registry } = makeRegistry({ timeoutMs: 30 });
  const { job, done } = registry.startJob({ args: { task: 'x', timeoutMs: 0 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(job.timeoutTimer, null, 'timeoutMs=0 不应创建超时定时器');
  assert.equal(job.timedOut, false);
  assert.equal(job.settled, false, '任务不应被超时收敛');
  assert.equal(job.status, 'running');
  assert.equal(job.child.killed, false);
  // 手动结束，避免用例悬挂
  job.child.emit('exit', 0, null);
  job.child.emit('close', 0, null);
  const summary = await withTimeout(done, 4000, '显式 0 超时任务');
  assert.equal(summary.status, 'completed');
});
// @AI-End Ou8Qh 20261203 Claude Code

// @AI-Begin Pv5Ri 20261203 Claude Code
test('超时任务的返回体包含已产生的输出', async () => {
  const { registry } = makeRegistry({ timeoutMs: 120 });
  const { job, done } = registry.startJob({ args: { task: 'x', timeoutMs: 120 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  job.child.stdout.write(JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: '已完成第一步：解析配置' }] },
  }) + '\n');
  await waitUntil(() => job.partialText !== '', 2000, '助手文本累积');
  const summary = await withTimeout(done, 4000, '超时保留输出');
  assert.equal(summary.status, 'timeout');
  assert.equal(job.partialText, '已完成第一步：解析配置');
  const text = buildResultText(summary, job);
  assert.match(text, /已产生的输出/);
  assert.match(text, /已完成第一步：解析配置/);
  assert.match(text, /Claude Code 执行失败/);
});
// @AI-End Pv5Ri 20261203 Claude Code

// @AI-Begin Qw9Sj 20261203 Claude Code
test('warnTimeoutMs 触发 notice 提醒但不终止任务', async () => {
  const { registry } = makeRegistry({ warnTimeoutMs: 30, warnIntervalMs: 20, timeoutMs: 0 });
  const { job, done } = registry.startJob({ args: { task: 'x', timeoutMs: 0 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  await waitUntil(
    () => job.events.filter((event) => event.type === 'notice' && event.level === 'warn').length >= 2,
    2000,
    '长时间提醒重复触发',
  );
  const notices = job.events.filter((event) => event.type === 'notice' && event.level === 'warn');
  assert.match(notices[0].text, /已运行/);
  assert.equal(job.settled, false, '提醒不得终止任务');
  assert.equal(job.timedOut, false);
  assert.equal(job.timeoutTimer, null);
  assert.equal(job.child.killed, false);
  job.child.emit('exit', 0, null);
  job.child.emit('close', 0, null);
  const summary = await withTimeout(done, 4000, '提醒任务');
  assert.equal(summary.status, 'completed');
  assert.equal(job.warnTimer, null, '任务结束后提醒定时器应被清掉');
});
// @AI-End Qw9Sj 20261203 Claude Code

test('退出码非 0 且无 result → status failed', async () => {
  const { registry } = makeRegistry();
  const { summary } = await runJob(registry, { task: 'x' }, (child) => {
    finish(child, { code: 2, stderr: ['boom'] });
  });
  assert.equal(summary.status, 'failed');
  assert.match(summary.error, /退出码 2/);
  assert.ok(summary.eventCount > 0);
});

test('stderr 逐行进 log 事件', async () => {
  const { registry } = makeRegistry();
  const { job } = await runJob(registry, { task: 'x' }, (child) => {
    finish(child, { code: 0, stderr: ['warn one', 'warn two'] });
  });
  const logs = job.events.filter((event) => event.type === 'log');
  assert.equal(logs.length, 2);
  assert.equal(logs[0].stream, 'stderr');
  assert.equal(logs[0].text, 'warn one');
});

test('result.is_error → status failed', async () => {
  const { registry } = makeRegistry();
  const { summary } = await runJob(registry, { task: 'x' }, (child) => {
    finish(child, {
      code: 0,
      lines: [{ type: 'result', subtype: 'error_max_turns', is_error: true, result: '', num_turns: 5 }],
    });
  });
  assert.equal(summary.status, 'failed');
  assert.equal(summary.hasResult, true);
  assert.equal(summary.numTurns, 5);
  assert.ok(summary.error !== '');
});

test('cwd 不存在 → 直接 failed，不 spawn', () => {
  const { registry, spawns } = makeRegistry();
  const { job, done } = registry.startJob({ args: { task: 'x' }, cwd: path.join(WORK_DIR, 'not-exists-dir') });
  assert.equal(spawns.length, 0);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /工作目录不存在/);
  assert.ok(done instanceof Promise);
});

test('task 为空 → 抛 TypeError', () => {
  const { registry } = makeRegistry();
  assert.throws(() => registry.startJob({ args: { task: '   ' } }), TypeError);
});

test('maxJobs 超限丢最旧的已结束任务', async () => {
  const { registry } = makeRegistry({ maxJobs: 1 });
  // @AI-Begin Jr4vQ 20261113 DSH
  const first = await runJob(registry, { task: 'first' }, (child) => finish(child, { code: 0, lines: [] }), 'sk');
  // @AI-End Jr4vQ 20261113 DSH
  assert.equal(registry.stats().total, 1);
  await runJob(registry, { task: 'second' }, (child) => finish(child, { code: 0, lines: [] }), 'sk');
  assert.equal(registry.stats().total, 1);
  assert.equal(registry.getJob(first.job.id), null, '最旧的已结束任务被丢弃');
  // @AI-Begin Jr5wR 20261113 DSH
  assert.equal(registry.listJobs(50, 'sk').length, 1);
  // @AI-End Jr5wR 20261113 DSH
});

// @AI-Begin Jr6xS 20261113 DSH
test('listJobs 按会话过滤、空会话返回空、按 startedAt 倒序、latestJobFor 按会话筛选', async () => {
  const { registry } = makeRegistry();
  const a = await runJob(registry, { task: 'a' }, (child) => finish(child, { code: 0, lines: [] }), 's1');
  const b = await runJob(registry, { task: 'b' }, (child) => finish(child, { code: 0, lines: [] }), 's1');
  const c = await runJob(registry, { task: 'c' }, (child) => finish(child, { code: 0, lines: [] }), 's2');

  const s1 = registry.listJobs(50, 's1');
  assert.equal(s1.length, 2, '只返回 s1 发起的任务');
  assert.deepEqual(s1.map((job) => job.label), ['b', 'a'], '同会话内按 startedAt 倒序');
  assert.equal(s1[0].sessionId, 's1', 'JobSummary 带发起会话 id');
  assert.deepEqual(registry.listJobs(50, 's2').map((job) => job.label), ['c']);
  assert.equal(registry.listJobs(50, '').length, 0, '没有会话上下文时不跨会话泄漏');
  assert.equal(registry.listJobs(50, 's-unknown').length, 0, '未知会话不返回别人的任务');
  assert.equal(registry.latestJobFor('s1').id, b.job.id);
  // @AI-Begin Jr8zV 20261113 DSH
  // 空会话没有归属：不选任何任务，避免把别的会话的任务暴露给面板
  assert.equal(registry.latestJobFor(''), null);
  // @AI-End Jr8zV 20261113 DSH
  assert.equal(a.job.id !== c.job.id, true);
});
// @AI-End Jr6xS 20261113 DSH

test('shutdown 取消进行中的任务', async () => {
  const { registry } = makeRegistry();
  const { job, done } = registry.startJob({ args: { task: 'x', timeoutMs: 5000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  registry.shutdown();
  const summary = await withTimeout(done, 4000, 'shutdown');
  assert.equal(summary.status, 'killed');
  assert.throws(() => registry.startJob({ args: { task: 'y' }, cwd: WORK_DIR }), /已卸载/);
});

test('publicJob(null) 返回 null', () => {
  const { registry } = makeRegistry();
  assert.equal(registry.publicJob(null), null);
});

// @AI-Begin Jt3Ye 20261116 Claude Code
test('resolvePermission 未知任务返回 ok:false', () => {
  const { registry } = makeRegistry();
  const result = registry.resolvePermission('job_00000000', 'r1', 'allow');
  assert.equal(result.ok, false);
  assert.match(result.error, /任务不存在/);
});

test('resolvePermission 无待审批请求 → ok:false', async () => {
  const { registry } = makeRegistry();
  const { job } = await runJob(registry, { task: 'x' }, (child) => finish(child, { code: 0, lines: [] }));
  const result = registry.resolvePermission(job.id, undefined, 'deny', '不需要');
  assert.equal(result.ok, false);
  assert.match(result.error, /没有等待中的权限请求/);
});

test('权限中继：登记请求 → 审批写决定 → 任务结束自动拒绝并清理目录', async () => {
  const { registry, spawns } = makeRegistry({ permissionRelay: true });
  const { job, done } = registry.startJob({
    args: { task: 'relay', timeoutMs: 10000 },
    cwd: WORK_DIR,
  });
  const dir = job.relayDir;
  assert.ok(dir !== '', '中继任务应创建目录');
  assert.ok(existsSync(path.join(dir, 'mcp.json')), '应写入 mcp.json');
  const mcp = JSON.parse(readFileSync(path.join(dir, 'mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.dsh_perm.env.CCCLI_RELAY_DIR, dir);
  assert.equal(spawns.length, 1);
  assert.ok(spawns[0].argv.includes('--permission-prompt-tool'));
  assert.equal(spawns[0].options.env.CCCLI_RELAY_DIR, dir, 'spawn 环境变量带中继目录');
  job.child.emit('spawn');

  writeFileSync(path.join(dir, 'req-r1.json'), JSON.stringify({
    requestId: 'r1',
    toolName: 'Bash',
    input: { command: 'ls' },
    toolUseId: 'toolu_1',
    reason: '需要执行命令',
    at: Date.now(),
  }), 'utf8');

  const pending = await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '待审批登记');
  assert.deepEqual(
    { requestId: pending.requestId, toolName: pending.toolName, reason: pending.reason },
    { requestId: 'r1', toolName: 'Bash', reason: '需要执行命令' },
  );
  const requestEvent = job.events.find((event) => event.type === 'permission' && event.phase === 'request');
  assert.ok(requestEvent, '应发出 permission request 事件');
  assert.equal(requestEvent.requestId, 'r1');
  assert.match(requestEvent.input, /ls/, 'input 序列化为文本');

  assert.deepEqual(registry.resolvePermission(job.id, undefined, 'allow'), { ok: true, requestId: 'r1' });
  const decision = JSON.parse(readFileSync(path.join(dir, 'dec-r1.json'), 'utf8'));
  assert.deepEqual(decision, { behavior: 'allow' });
  assert.equal(registry.publicJob(job).pendingPermission, null);
  assert.ok(job.events.some((event) => event.type === 'permission'
    && event.phase === 'decision' && event.requestId === 'r1' && event.decision === 'allow'));

  // @AI-Begin V1c3K 20261119 Claude Code
  // 已决定的请求再次提交必须被识别为 already_decided，不能覆盖原决定
  const again = registry.resolvePermission(job.id, 'r1', 'allow');
  assert.equal(again.ok, false);
  assert.equal(again.code, 'already_decided');
  assert.match(again.error, /已有决定/);
  // @AI-End V1c3K 20261119 Claude Code

  // 第二个请求留给任务结束自动拒绝
  writeFileSync(path.join(dir, 'req-r2.json'), JSON.stringify({
    requestId: 'r2',
    toolName: 'Write',
    at: Date.now(),
  }), 'utf8');
  await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '第二个待审批登记');

  finish(job.child, { code: 0, lines: [] });
  const summary = await withTimeout(done, 4000, '中继任务');
  assert.equal(summary.status, 'completed');
  assert.equal(existsSync(dir), false, '任务结束后中继目录被删除');
  const auto = job.events.find((event) => event.type === 'permission'
    && event.requestId === 'r2' && event.phase === 'decision');
  assert.ok(auto, '任务结束应自动拒绝未决请求');
  assert.equal(auto.decision, 'deny');
  assert.match(auto.message, /任务已结束/);
});
// @AI-End Jt3Ye 20261116 Claude Code

// @AI-Begin W2d4L 20261119 Claude Code
test('权限中继：请求带 timeoutMs 时暴露 input/toolUseId/expiresAt', async () => {
  const { registry } = makeRegistry({ permissionRelay: true });
  const { job, done } = registry.startJob({ args: { task: 'relay-a', timeoutMs: 10000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const dir = job.relayDir;
  const at = Date.now();
  writeFileSync(path.join(dir, 'req-rA.json'), JSON.stringify({
    requestId: 'rA',
    toolName: 'Bash',
    input: { command: 'pwd' },
    toolUseId: 'toolu_a',
    reason: '需要执行命令',
    at,
    timeoutMs: 1000,
  }), 'utf8');

  const pending = await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '待审批登记');
  assert.equal(pending.requestId, 'rA');
  assert.equal(pending.toolUseId, 'toolu_a');
  assert.equal(pending.input, JSON.stringify({ command: 'pwd' }), 'input 以文本形式暴露');
  assert.equal(pending.expiresAt, at + 1000, 'expiresAt = at + timeoutMs');

  const requestEvent = job.events.find((event) => event.type === 'permission'
    && event.phase === 'request' && event.requestId === 'rA');
  assert.ok(requestEvent, '应发出 permission request 事件');
  assert.equal(requestEvent.expiresAt, at + 1000, 'request 事件也带 expiresAt');

  finish(job.child, { code: 0, lines: [] });
  await withTimeout(done, 4000, 'relay-a 任务');
});

test('权限中继：超时未决请求自动拒绝并过期', async () => {
  const { registry } = makeRegistry({ permissionRelay: true });
  const { job, done } = registry.startJob({ args: { task: 'relay-b', timeoutMs: 15000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const dir = job.relayDir;
  writeFileSync(path.join(dir, 'req-rX.json'), JSON.stringify({
    requestId: 'rX',
    toolName: 'Bash',
    input: {},
    toolUseId: 'toolu_x',
    at: Date.now(),
    timeoutMs: 1000,
  }), 'utf8');
  await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '待审批登记');

  const expiredEvent = await waitUntil(() => job.events.find((event) => event.type === 'permission'
    && event.phase === 'decision' && event.requestId === 'rX'), 4000, '超时自动拒绝');
  assert.equal(expiredEvent.decision, 'deny');
  assert.equal(expiredEvent.expired, true);
  assert.match(expiredEvent.message, /超时/);

  const decision = JSON.parse(readFileSync(path.join(dir, 'dec-rX.json'), 'utf8'));
  assert.equal(decision.behavior, 'deny');
  assert.match(decision.message, /超时/);
  assert.equal(registry.publicJob(job).pendingPermission, null, '过期后不再待审批');

  finish(job.child, { code: 0, lines: [] });
  await withTimeout(done, 4000, 'relay-b 任务');
});

test('resolvePermission 对已超时请求返回 code=expired', async () => {
  const { registry } = makeRegistry({ permissionRelay: true });
  const { job, done } = registry.startJob({ args: { task: 'relay-c', timeoutMs: 15000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const dir = job.relayDir;
  writeFileSync(path.join(dir, 'req-rY.json'), JSON.stringify({
    requestId: 'rY',
    toolName: 'Bash',
    at: Date.now(),
    timeoutMs: 1000,
  }), 'utf8');
  await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '待审批登记');
  await waitUntil(() => job.events.find((event) => event.type === 'permission'
    && event.phase === 'decision' && event.requestId === 'rY' && event.expired === true), 4000, '超时自动拒绝');

  const result = registry.resolvePermission(job.id, 'rY', 'allow');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'expired');
  assert.match(result.error, /已超时/);

  finish(job.child, { code: 0, lines: [] });
  await withTimeout(done, 4000, 'relay-c 任务');
});
// @AI-End W2d4L 20261119 Claude Code

// @AI-Begin Gn9Ue 20261214 Claude Code
// @AI-Begin S2zN6 20261216 Claude Code
test('会话级权限模式：默认 bypassPermissions、按会话覆盖 argv、非法值不改当前值', async () => {
// @AI-End S2zN6 20261216 Claude Code
  const { registry } = makeRegistry();
  // @AI-Begin T4bK9 20261216 Claude Code
  assert.equal(registry.sessionPermissionMode('s1'), 'bypassPermissions', '默认 bypassPermissions');
  assert.equal(registry.sessionPermissionMode(''), 'bypassPermissions', '空会话回退 bypassPermissions');
  // @AI-End T4bK9 20261216 Claude Code

  const missing = registry.setSessionPermissionMode('', 'plan');
  assert.equal(missing.ok, false, '缺少 sessionId 应失败');

  const bad = registry.setSessionPermissionMode('s1', 'nope');
  assert.equal(bad.ok, false, '非法模式应失败');
  // @AI-Begin U7cH3 20261216 Claude Code
  assert.equal(registry.sessionPermissionMode('s1'), 'bypassPermissions', '非法模式不改变当前值');
  // @AI-End U7cH3 20261216 Claude Code

  const startAndFinish = (task, ownerSessionId) => {
    const started = registry.startJob({ args: { task, timeoutMs: 5000 }, cwd: WORK_DIR, ownerSessionId });
    started.job.child.emit('spawn');
    return started;
  };
  const valueOf = (argv, flag) => argv[argv.indexOf(flag) + 1];

  // plan：不走审批，无中继
  assert.deepEqual(registry.setSessionPermissionMode('s1', 'plan'), { ok: true, sessionId: 's1', permissionMode: 'plan' });
  const planJob = startAndFinish('mode-plan', 's1');
  assert.equal(planJob.job.permissionMode, 'plan');
  assert.equal(valueOf(planJob.job.argv, '--permission-mode'), 'plan');
  assert.equal(valueOf(planJob.job.argv, '--permission-prompts'), 'none');
  assert.equal(planJob.job.argv.includes('--permission-prompt-tool'), false);
  assert.equal(planJob.job.argv.includes('--mcp-config'), false);
  assert.equal(planJob.job.relayDir, '');
  finish(planJob.job.child, { code: 0 });
  await withTimeout(planJob.done, 4000, 'mode-plan');

  // acceptEdits：开审批面，走权限中继
  registry.setSessionPermissionMode('s1', 'acceptEdits');
  const editJob = startAndFinish('mode-acceptEdits', 's1');
  assert.equal(editJob.job.permissionMode, 'acceptEdits');
  assert.equal(valueOf(editJob.job.argv, '--permission-mode'), 'acceptEdits');
  assert.equal(valueOf(editJob.job.argv, '--permission-prompts'), 'host');
  assert.equal(valueOf(editJob.job.argv, '--permission-prompt-tool'), 'mcp__dsh_perm__approve');
  assert.ok(editJob.job.argv.includes('--mcp-config'), '审批模式应带 mcp 配置');
  assert.notEqual(editJob.job.relayDir, '');
  finish(editJob.job.child, { code: 0 });
  await withTimeout(editJob.done, 4000, 'mode-acceptEdits');

  // bypassPermissions / dontAsk：不产生审批，无中继
  for (const mode of ['bypassPermissions', 'dontAsk']) {
    registry.setSessionPermissionMode('s1', mode);
    const job = startAndFinish('mode-' + mode, 's1');
    assert.equal(job.job.permissionMode, mode);
    assert.equal(valueOf(job.job.argv, '--permission-mode'), mode);
    assert.equal(valueOf(job.job.argv, '--permission-prompts'), 'none');
    assert.equal(job.job.argv.includes('--permission-prompt-tool'), false);
    assert.equal(job.job.argv.includes('--mcp-config'), false);
    assert.equal(job.job.relayDir, '');
    finish(job.job.child, { code: 0 });
    await withTimeout(job.done, 4000, 'mode-' + mode);
  }

  // @AI-Begin V9dL5 20261216 Claude Code
  // 另一个会话不受影响，仍是默认 bypassPermissions（不审批、无中继）
  // @AI-End V9dL5 20261216 Claude Code
  const other = startAndFinish('mode-other', 's2');
  // @AI-Begin W1eP8 20261216 Claude Code
  assert.equal(other.job.permissionMode, 'bypassPermissions', '其他会话保持默认 bypassPermissions');
  assert.equal(valueOf(other.job.argv, '--permission-mode'), 'bypassPermissions');
  assert.equal(valueOf(other.job.argv, '--permission-prompts'), 'none');
  assert.equal(other.job.argv.includes('--mcp-config'), false);
  // @AI-End W1eP8 20261216 Claude Code
  finish(other.job.child, { code: 0 });
  await withTimeout(other.done, 4000, 'mode-other');

  // 无 ownerSessionId：保持改造前的配置默认 bypassPermissions，且无中继
  const legacy = startAndFinish('mode-legacy', undefined);
  assert.equal(legacy.job.permissionMode, 'bypassPermissions', '无会话沿用配置默认');
  assert.equal(valueOf(legacy.job.argv, '--permission-prompts'), 'none');
  assert.equal(legacy.job.argv.includes('--permission-prompt-tool'), false);
  assert.equal(legacy.job.argv.includes('--mcp-config'), false);
  assert.equal(legacy.job.relayDir, '');
  finish(legacy.job.child, { code: 0 });
  await withTimeout(legacy.done, 4000, 'mode-legacy');
});
// @AI-End Gn9Ue 20261214 Claude Code

// @AI-Begin Jb3Es 20261113 DSH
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
  console.error('\njobs.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\njobs.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Jb3Es 20261113 DSH
// @AI-End Jb2Es 20261113 DSH
