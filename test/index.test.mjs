// @AI-Begin Ix5Vs 20261113 DSH
/**
 * index.js 装配单测 + tool.js 返回文本集成测试。
 *
 * 用假 ctx / 假子进程，不依赖真实 DSH：验证 apply 同步不抛错、注册点齐全、缺失服务降级，
 * 以及 `claude_cli` 前台/后台返回文本与契约 §2 的结构一致。
 *
 * 运行：node test/index.test.mjs
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { apply, inject } from '../index.js';
import { createJobRegistry, normalizeConfig } from '../lib/jobs.js';
import { DELEGATION_SKILL, PARALLEL_DEV_SKILL } from '../lib/skill.js';
// @AI-Begin Ix7Xt 20261116 Claude Code
import { buildFooter, createClaudeCliTool, createPermissionTool } from '../lib/tool.js';
// @AI-End Ix7Xt 20261116 Claude Code

const WORK_DIR = mkdtempSync(path.join(os.tmpdir(), 'dsh-claude-cli-index-'));

/** @type {{ name: string, message: string }[]} */
const failures = [];
let passed = 0;

/**
 * 假子进程。
 */
class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.pid = undefined;
    this.killed = false;
  }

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
 * 造注册表：spawnImpl 立刻回放给定输出行。
 * @param {string[]} lines 输出行。
 * @param {{ code?: number }} [options] 退出码。
 * @returns {object} 注册表。
 */
function makeRegistry(lines, options = {}) {
  return createJobRegistry({
    config: { claudePath: process.execPath },
    logger: null,
    spawnImpl: () => {
      const child = new FakeChild();
      setImmediate(() => {
        child.emit('spawn');
        if (lines.length > 0) child.stdout.write(lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
        child.stdout.end();
        child.stderr.end();
        setImmediate(() => {
          const code = options.code ?? 0;
          child.emit('exit', code, null);
          child.emit('close', code, null);
        });
      });
      return child;
    },
  });
}

/**
 * 假 ctx：记录注册项与 effect。
 * @param {{ tools?: boolean, webServer?: boolean, skills?: boolean, effect?: boolean }} [available] 可用服务。
 * @returns {object} 假 ctx 与记录。
 */
function makeCtx(available = {}) {
  const record = { tools: [], routes: [], skills: [], effects: [], warns: [] };
  const ctx = {
    logger: {
      warn: (message) => record.warns.push(String(message)),
      info: () => {},
    },
  };
  if (available.tools !== false) {
    ctx.tools = { register: (definition) => record.tools.push(definition) };
  }
  if (available.webServer !== false) {
    ctx.webServer = { register: (route) => record.routes.push(route) };
  }
  if (available.skills !== false) {
    ctx.skills = { register: (skill) => record.skills.push(skill) };
  }
  if (available.effect !== false) {
    ctx.effect = (fn, label) => {
      record.effects.push({ label, dispose: fn() });
    };
  }
  // @AI-Begin Ep5Rs 20261203 Claude Code
  // 设置页保存依赖 Host 的 configEditor 与 fiber entry；只有显式传入时才挂 get()。
  ctx.fiber = { entry: { id: 'claude-cli' } };
  if (available.configEditor !== undefined) {
    ctx.get = (name) => (name === 'configEditor' ? available.configEditor : undefined);
  }
  // @AI-End Ep5Rs 20261203 Claude Code
  return { ctx, record };
}

/**
 * 造一个前台工具执行上下文。
 * @param {AbortSignal} [signal] 取消信号。
 * @returns {object} 假 exec。
 */
function makeExec(signal = new AbortController().signal) {
  return { callId: 'call-1', signal, agent: { session: { id: 's1', cwd: WORK_DIR } } };
}

// @AI-Begin Fq8St 20261203 Claude Code
/**
 * 造最小配置路由请求对象（回环地址 + 可选 JSON body）。
 * @param {string} method HTTP 方法。
 * @param {string} [body] JSON 文本。
 * @returns {object} 假 IncomingMessage。
 */
function makeConfigReq(method, body) {
  const req = new EventEmitter();
  req.method = method;
  req.url = '/api/dsh-claude-cli/config';
  req.headers = { host: '127.0.0.1' };
  req.socket = { remoteAddress: '127.0.0.1' };
  setImmediate(() => {
    if (body !== undefined) req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  });
  return req;
}

/**
 * 造最小配置路由响应对象。
 * @returns {object} 假 ServerResponse。
 */
function makeConfigRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      res.headers[String(name).toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined) res.body += String(chunk);
    },
  };
  return res;
}
// @AI-End Fq8St 20261203 Claude Code

/** 登记一个用例。 */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

console.log('index.test.mjs');

test('inject 声明 tools/webServer/skills', () => {
  assert.deepEqual(inject, ['tools', 'webServer', 'skills']);
});

// @AI-Begin Iu1nQ 20261118 Claude Code
// @AI-Begin R7pL2 20261119 Claude Code
// @AI-Begin Bl3Mn 20261203 Claude Code
// @AI-Begin Vh6Lz 20261216 Claude Code
test('apply 注册工具 / 8 条路由 / 技能 / 生命周期，且同步不抛错', () => {
// @AI-End Vh6Lz 20261216 Claude Code
// @AI-End Bl3Mn 20261203 Claude Code
// @AI-End R7pL2 20261119 Claude Code
// @AI-End Iu1nQ 20261118 Claude Code
  const { ctx, record } = makeCtx();
  const returned = apply(ctx, { permissionMode: 'acceptEdits' });
  assert.equal(returned, undefined, 'apply 必须同步返回');
  // @AI-Begin Ix8Yu 20261116 Claude Code
  assert.equal(record.tools.length, 2, 'claude_cli + claude_cli_permission');
  assert.deepEqual(record.tools.map((tool) => tool.name), ['claude_cli', 'claude_cli_permission']);
  // @AI-End Ix8Yu 20261116 Claude Code
  assert.deepEqual(record.routes.map((route) => route.path), [
    '/api/dsh-claude-cli/health',
    '/api/dsh-claude-cli/state',
    '/api/dsh-claude-cli/cancel',
    // @AI-Begin K4nWz 20261119 Claude Code
    '/api/dsh-claude-cli/permission',
    // @AI-End K4nWz 20261119 Claude Code
    // @AI-Begin Yd9kR 20261214 Claude Code
    '/api/dsh-claude-cli/permission-mode',
    // @AI-End Yd9kR 20261214 Claude Code
    '/api/dsh-claude-cli/detect',
    // @AI-Begin Iv3mR 20261118 Claude Code
    '/api/dsh-claude-cli/version',
    // @AI-End Iv3mR 20261118 Claude Code
    // @AI-Begin Wj7Pq 20261216 Claude Code
    '/api/dsh-claude-cli/config',
    // @AI-End Wj7Pq 20261216 Claude Code
  ]);
  assert.ok(record.routes.every((route) => route.kind === 'exact'));
  assert.ok(record.skills.length === 2, '两个技能：委派规程 + parallel-dev');
  assert.deepEqual(record.skills.map((skill) => skill.name), ['claude-cli-delegation', 'parallel-dev']);
  // @AI-Begin Ix9Zv 20261116 Claude Code
  // @AI-Begin Iw7pS 20261118 Claude Code
  // @AI-Begin M8qTv 20261119 Claude Code
  // @AI-Begin Cn9Pq 20261203 Claude Code
  // @AI-Begin Xk8Qr 20261216 Claude Code
  assert.equal(record.effects.length, 13, '工具 2 + 路由 8 + 技能 2 + 生命周期 1 = 13 个 effect');
  // @AI-End Xk8Qr 20261216 Claude Code
  // @AI-End Cn9Pq 20261203 Claude Code
  // @AI-End M8qTv 20261119 Claude Code
  // @AI-End Iw7pS 20261118 Claude Code
  // @AI-End Ix9Zv 20261116 Claude Code
  for (const item of record.effects) assert.equal(typeof item.label, 'string');
  for (const item of record.effects) {
    if (typeof item.dispose === 'function') assert.doesNotThrow(() => item.dispose());
  }
  assert.deepEqual(record.warns, []);
});

// @AI-Begin Sk8uV 20261113 DSH
test('技能定义：委派规程与 parallel-dev 的口径对齐本插件', () => {
  assert.equal(DELEGATION_SKILL.name, 'claude-cli-delegation');
  assert.equal(PARALLEL_DEV_SKILL.name, 'parallel-dev');
  assert.equal(PARALLEL_DEV_SKILL.source, 'runtime');
  assert.match(PARALLEL_DEV_SKILL.description, /claude_cli/);

  // @AI-Begin Uv5Tz 20261217 Claude Code
  assert.equal(typeof DELEGATION_SKILL.content, 'string', 'DELEGATION_SKILL.content 必须是字符串');
  assert.equal(typeof PARALLEL_DEV_SKILL.content, 'string', 'PARALLEL_DEV_SKILL.content 必须是字符串');
  assert.ok(DELEGATION_SKILL.content.length > 0, 'DELEGATION_SKILL.content 非空');
  assert.ok(PARALLEL_DEV_SKILL.content.length > 0, 'PARALLEL_DEV_SKILL.content 非空');
  assert.match(DELEGATION_SKILL.content, /Claude Code 委派规程/);
  assert.match(DELEGATION_SKILL.content, /claude_cli/);
  assert.match(DELEGATION_SKILL.content, /permissionRelay/);
  assert.match(PARALLEL_DEV_SKILL.content, /并行开发编排 SOP/);
  assert.match(PARALLEL_DEV_SKILL.content, /claude_cli/);
  assert.doesNotMatch(PARALLEL_DEV_SKILL.content, /claude_code/);
  assert.match(PARALLEL_DEV_SKILL.content, /git worktree add/);
  assert.match(PARALLEL_DEV_SKILL.content, /run_in_background/);
  assert.match(PARALLEL_DEV_SKILL.content, /会话页「Claude Code」视图/);
  // @AI-End Uv5Tz 20261217 Claude Code
});
// @AI-End Sk8uV 20261113 DSH

test('服务缺失时 warn 降级、不抛错', () => {
  const { ctx, record } = makeCtx({ tools: false, webServer: false, skills: false });
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.equal(record.tools.length, 0);
  assert.equal(record.routes.length, 0);
  assert.equal(record.skills.length, 0);
  assert.equal(record.warns.length, 3, '三个服务各 warn 一次：' + record.warns.join(' | '));
  assert.ok(record.warns.every((message) => message.startsWith('[dsh-claude-cli]')));
});

test('非法配置只 warn 不抛错', () => {
  const { ctx, record } = makeCtx();
  assert.doesNotThrow(() => apply(ctx, { effort: 'turbo', timeoutMs: -1, maxJobs: 'x' }));
  assert.ok(record.warns.length >= 3, '非法配置应 warn：' + record.warns.join(' | '));
  // @AI-Begin Ix1Aw 20261116 Claude Code
  assert.equal(record.tools.length, 2);
  // @AI-End Ix1Aw 20261116 Claude Code
});

test('ctx 为 undefined / 无 effect 时不抛错', () => {
  assert.doesNotThrow(() => apply(undefined, {}));
  const { ctx, record } = makeCtx({ effect: false });
  assert.doesNotThrow(() => apply(ctx, {}));
  // @AI-Begin Ix2Bx 20261116 Claude Code
  assert.equal(record.tools.length, 2);
  // @AI-End Ix2Bx 20261116 Claude Code
  // @AI-Begin Iy9kT 20261118 Claude Code
  // @AI-Begin B3xHs 20261119 Claude Code
  // @AI-Begin Do2Qr 20261203 Claude Code
  // @AI-Begin Yl9Rs 20261216 Claude Code
  assert.equal(record.routes.length, 8);
  // @AI-End Yl9Rs 20261216 Claude Code
  // @AI-End Do2Qr 20261203 Claude Code
  // @AI-End B3xHs 20261119 Claude Code
  // @AI-End Iy9kT 20261118 Claude Code
});

test('工具定义：schema 与 output 对齐契约 §2', () => {
  const registry = makeRegistry([]);
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  assert.equal(tool.name, 'claude_cli');
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, ['task']);
  assert.deepEqual(Object.keys(tool.parameters.properties), [
    'task', 'cwd', 'model', 'effort', 'permissionMode',
    // @AI-Begin Ix4Dz 20261116 Claude Code
    'permissionRelay',
    // @AI-End Ix4Dz 20261116 Claude Code
    'allowedTools',
    'appendSystemPrompt', 'resume', 'maxBudgetUsd', 'run_in_background', 'timeoutMs',
  ]);
  // @AI-Begin Ix3Cy 20261116 Claude Code
  assert.equal(tool.parameters.properties.permissionRelay.type, 'boolean');
  assert.ok(!tool.parameters.required.includes('permissionRelay'), 'permissionRelay 可选');
  // @AI-End Ix3Cy 20261116 Claude Code
  assert.deepEqual(tool.parameters.properties.effort.enum, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(tool.parameters.properties.permissionMode.enum, [
    'acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan',
  ]);
  assert.deepEqual(tool.output.schema.required, ['text']);
  // DSH 的 render 签名是 (args, value)：第二个参数才是 execute 返回值。
  assert.deepEqual(tool.output.render({}, { text: 'hi' }), [{ type: 'text', text: 'hi' }]);
  assert.equal(tool.isConcurrencySafe(), false);
});

// @AI-Begin Ix5Eaa 20261116 Claude Code
test('工具表含 claude_cli_permission，参数对齐契约 §9', () => {
  const registry = makeRegistry([]);
  const tool = createPermissionTool({ registry, config: normalizeConfig({}, null), logger: null });
  assert.equal(tool.name, 'claude_cli_permission');
  assert.deepEqual(tool.parameters.required, ['jobId', 'decision']);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['jobId', 'requestId', 'decision', 'message']);
  assert.deepEqual(tool.parameters.properties.decision.enum, ['allow', 'deny']);
  assert.deepEqual(tool.output.schema.required, ['text']);
  assert.deepEqual(tool.output.render({}, { text: 'x' }), [{ type: 'text', text: 'x' }]);
  assert.equal(tool.isConcurrencySafe(), false);
});

test('claude_cli_permission：任务不存在 / 无待审批时给中文说明', async () => {
  const registry = makeRegistry([]);
  const tool = createPermissionTool({ registry, config: normalizeConfig({}, null), logger: null });
  const missing = await tool.execute({ jobId: 'job_00000000', decision: 'allow' });
  assert.match(missing.text, /找不到任务/);

  const started = registry.startJob({ args: { task: 'x', timeoutMs: 5000 }, cwd: WORK_DIR });
  const empty = await tool.execute({ jobId: started.job.id, decision: 'deny', message: '不需要' });
  assert.match(empty.text, /没有等待中的权限请求/);
  await started.done;
});

test('页脚在有 pendingPermission 时追加 pending 行', () => {
  const summary = {
    id: 'job_1a2b3c4d',
    claudeSessionId: 'sid',
    model: 'claude-x',
    permissionMode: 'acceptEdits',
    numTurns: 1,
    costUsd: 0,
    durationMs: 1000,
    cwd: 'C:/work',
    status: 'running',
    pendingPermission: { requestId: 'r1', toolName: 'Bash', reason: '需要执行命令', at: 1 },
  };
  const footer = buildFooter(summary, new Map());
  assert.match(footer, /pending: Bash（可在面板上允许.拒绝，或用 claude_cli_permission 审批后继续）$/);
  const plain = buildFooter({ ...summary, pendingPermission: null }, new Map());
  assert.doesNotMatch(plain, /pending:/);
});
// @AI-End Ix5Eaa 20261116 Claude Code

test('前台执行：返回文本含正文 + 固定页脚', async () => {
  const registry = makeRegistry([
    { type: 'system', subtype: 'init', session_id: 'sid-1', cwd: WORK_DIR, model: 'claude-sonnet-4', tools: ['Bash'] },
    { type: 'assistant', message: { content: [{ type: 'text', text: '收到' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'pwd' } }] } },
    { type: 'result', subtype: 'success', is_error: false, result: '收到', session_id: 'sid-1', duration_ms: 1234, duration_api_ms: 900, total_cost_usd: 0.05, num_turns: 2 },
  ]);
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  const { text } = await tool.execute({ task: '只回复两个字：收到' }, makeExec());
  const lines = text.split('\n');
  assert.equal(lines[0], '收到');
  assert.equal(lines[1], '');
  assert.equal(lines[2], '---');
  assert.match(lines[3], /^session: sid-1$/);
  assert.match(lines[4], /^job: job_[0-9a-f]{8}  （会话页「Claude Code」视图可看完整事件流）$/);
  // @AI-Begin B7nR4 20261216 Claude Code
  assert.equal(lines[5], 'model: claude-sonnet-4 · permission: bypassPermissions · turns: 2 · cost: $0.0500 · duration: 1.2s');
  // @AI-End B7nR4 20261216 Claude Code
  assert.equal(lines[6], 'tools: Bash×2');
  assert.equal(lines[7], 'cwd: ' + path.resolve(WORK_DIR));
  assert.equal(lines[8], 'status: completed');
  assert.equal(lines.length, 9);
});

test('前台执行：无工具调用时省略 tools 行，无正文时用固定占位', async () => {
  const registry = makeRegistry([
    { type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1, total_cost_usd: 0 },
  ]);
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  const { text } = await tool.execute({ task: 'x' }, makeExec());
  assert.ok(text.startsWith('（Claude Code 没有返回文本结果）\n\n---\n'));
  assert.ok(!text.includes('tools: '), '无工具调用不应出现 tools 行');
  assert.match(text, /session: 未捕获/);
  // @AI-Begin T3kP8 20261216 Claude Code
  assert.match(text, /model: 默认 · permission: bypassPermissions · turns: 1 · cost: \$0\.0000/);
  // @AI-End T3kP8 20261216 Claude Code
  assert.match(text, /status: completed$/);
});

test('前台执行：失败返回固定失败正文 + 真实 status', async () => {
  const registry = makeRegistry([], { code: 3 });
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  const { text } = await tool.execute({ task: 'x' }, makeExec());
  assert.match(text, /^Claude Code 执行失败：/);
  assert.match(text, /status: failed$/);
});

test('后台执行：立即返回三行固定文本', async () => {
  const registry = makeRegistry([]);
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  const { text } = await tool.execute({ task: '一个很长很长的后台任务'.repeat(10), run_in_background: true }, makeExec());
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^已在后台启动 Claude Code 任务：job_[0-9a-f]{8}$/);
  assert.ok(lines[1].startsWith('label: '));
  assert.ok(lines[1].length <= 'label: '.length + 61);
  assert.match(lines[2], /会话页「Claude Code」视图可以看到实时事件流；用 job_output job_id="job_[0-9a-f]{8}" 取回结果。/);
  assert.equal(registry.stats().total, 1);
});

test('exec.signal 已 abort 时取消任务', async () => {
  const controller = new AbortController();
  const registry = createJobRegistry({
    config: { claudePath: process.execPath },
    logger: null,
    spawnImpl: () => new FakeChild(),
  });
  const tool = createClaudeCliTool({ registry, config: normalizeConfig({}, null), logger: null });
  const exec = makeExec(controller.signal);
  const promise = tool.execute({ task: '长任务' }, exec);
  controller.abort();
  const { text } = await promise;
  assert.match(text, /status: killed$/);
  assert.equal(registry.stats().running, 0);
});

// @AI-Begin Gr3Tu 20261203 Claude Code
test('config 路由共享 apply 创建的 configManager（保存走 configEditor.edit）', async () => {
  const calls = [];
  const editor = {
    edit: async (entry, buildNext) => {
      calls.push({ entry, next: buildNext() });
    },
  };
  const { ctx, record } = makeCtx({ configEditor: editor });
  apply(ctx, {});

  // @AI-Begin Zc2Tn 20261216 Claude Code
  const route = record.routes.find((item) => item.path === '/api/dsh-claude-cli/config');
  assert.ok(route, '缺少 /config 路由');
  // @AI-End Zc2Tn 20261216 Claude Code

  const getRes = makeConfigRes();
  // @AI-Begin Ab3Uv 20261216 Claude Code
  await route.handler(makeConfigReq('GET'), getRes);
  // @AI-End Ab3Uv 20261216 Claude Code
  assert.equal(getRes.statusCode, 200);
  const described = JSON.parse(getRes.body);
  assert.equal(described.canSave, true);
  assert.equal(described.config.permissionMode, 'bypassPermissions');
  assert.equal(described.defaults.maxJobs, 30);

  const postRes = makeConfigRes();
  // @AI-Begin Bc4Vw 20261216 Claude Code
  await route.handler(
  // @AI-End Bc4Vw 20261216 Claude Code
    makeConfigReq('POST', JSON.stringify({ config: { model: 'claude-sonnet-5-5' } })),
    postRes,
  );
  assert.equal(postRes.statusCode, 200);
  assert.deepEqual(calls[0].entry, { id: 'claude-cli' });
  assert.equal(calls[0].next.model, 'claude-sonnet-5-5');
  assert.equal(calls[0].next.permissionMode, 'bypassPermissions');
  assert.equal(JSON.parse(postRes.body).config.model, 'claude-sonnet-5-5');
});
// @AI-End Gr3Tu 20261203 Claude Code

// @AI-Begin Ix6Ws 20261113 DSH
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
  console.error('\nindex.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\nindex.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Ix6Ws 20261113 DSH
// @AI-End Ix5Vs 20261113 DSH
