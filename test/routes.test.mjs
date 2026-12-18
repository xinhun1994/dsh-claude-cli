// @AI-Begin Rt7Fs 20261113 DSH
/**
// @AI-Begin Ii8Uu 20261203 Claude Code
// @AI-Begin Mc2Vt 20261216 Claude Code
 * lib/routes.js 单测：8 条路由 + 回环/方法校验 + JSON body + /state 分页语义。
// @AI-End Mc2Vt 20261216 Claude Code
// @AI-End Ii8Uu 20261203 Claude Code
 *
 * 用假 req/res（EventEmitter + 记录响应）与假子进程，不依赖真实 DSH / HTTP 服务器。
 * 运行：node test/routes.test.mjs
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
// @AI-Begin X1k8L 20261119 Claude Code
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
// @AI-End X1k8L 20261119 Claude Code
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

// @AI-Begin Qa2Bc 20261203 Claude Code
import { createConfigManager } from '../lib/config-edit.js';
// @AI-End Qa2Bc 20261203 Claude Code
import { createJobRegistry, normalizeConfig } from '../lib/jobs.js';
import {
  buildRoutes,
  isTrustedRequest,
  readJsonBody,
  ROUTE_PREFIX,
  writeJson,
} from '../lib/routes.js';

const WORK_DIR = mkdtempSync(path.join(os.tmpdir(), 'dsh-claude-cli-routes-'));

/** @type {{ name: string, message: string }[]} */
const failures = [];
let passed = 0;

/**
 * 假请求：可指定方法、URL、请求头、远端地址与 body。
 * @param {{ method?: string, url?: string, headers?: object, remoteAddress?: string | null, body?: string }} [options] 请求特征。
 * @returns {object} 假 IncomingMessage。
 */
function makeReq(options = {}) {
  const req = new EventEmitter();
  req.method = options.method ?? 'GET';
  req.url = options.url ?? '/';
  req.headers = { host: '127.0.0.1', ...(options.headers ?? {}) };
  req.socket = { remoteAddress: options.remoteAddress === undefined ? '127.0.0.1' : options.remoteAddress };
  const body = options.body;
  setImmediate(() => {
    if (body !== undefined) req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  });
  return req;
}

/**
 * 假响应：记录状态码、响应头与 body。
 * @returns {object} 假 ServerResponse。
 */
function makeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    ended: false,
    setHeader(name, value) {
      res.headers[String(name).toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined) res.body += String(chunk);
      res.ended = true;
    },
  };
  return res;
}

/**
 * 取响应 JSON。
 * @param {object} res 假响应。
 * @returns {any} 解析后的 JSON。
 */
function jsonOf(res) {
  assert.equal(res.ended, true, '响应未结束');
  return JSON.parse(res.body);
}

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
 * 造注册表（spawn 换成假子进程）。
 * @param {object} [config] 配置覆盖。
 * @returns {{ registry: object, spawns: object[] }} 注册表与 spawn 记录。
 */
function makeRegistry(config = {}) {
  const spawns = [];
  const registry = createJobRegistry({
    config: { claudePath: process.execPath, ...config },
    logger: null,
    spawnImpl: (command, argv, options) => {
      const child = new FakeChild();
      spawns.push({ child, command, argv, options });
      return child;
    },
  });
  return { registry, spawns };
}

/**
 * 起一个任务并输出若干行后结束。
 * @param {object} registry 注册表。
 * @param {string[]} lines 输出行。
 * @param {{ code?: number, task?: string, ownerSessionId?: string }} [options] 其他选项。
 * @returns {Promise<object>} JobSummary。
 */
async function finishedJob(registry, lines, options = {}) {
  const { job, done } = registry.startJob({
    args: { task: options.task ?? 'x', timeoutMs: 5000 },
    cwd: WORK_DIR,
    ownerSessionId: options.ownerSessionId ?? '',
  });
  job.child.emit('spawn');
  if (lines.length > 0) job.child.stdout.write(lines.join('\n') + '\n');
  job.child.stdout.end();
  job.child.stderr.end();
  setImmediate(() => {
    job.child.emit('exit', options.code ?? 0, null);
    job.child.emit('close', options.code ?? 0, null);
  });
  return done;
}

/**
 * 找到某条路由。
 * @param {object[]} routes 路由表。
 * @param {string} suffix 路径后缀，如 '/state'。
 * @returns {object} 路由。
 */
function routeOf(routes, suffix) {
  const route = routes.find((item) => item.path === ROUTE_PREFIX + suffix);
  assert.ok(route, '缺少路由 ' + suffix);
  return route;
}

// @AI-Begin Rf3Ka 20261216 Claude Code
/**
 * 取 `/config` 路由（已合并为单条 exact 路由，内部按方法分发 GET/POST）。
 * @param {object[]} routes 路由表。
 * @param {'GET' | 'POST'} [method] 方法（合并后已忽略，仅为兼容调用处保留）。
 * @returns {object} 路由。
 */
function configRouteOf(routes, method) {
  const route = routes.find((item) => item.path === ROUTE_PREFIX + '/config');
  assert.ok(route, '缺少 /config 路由');
  return route;
}
// @AI-End Rf3Ka 20261216 Claude Code

// @AI-Begin A4n7P 20261119 Claude Code
/**
 * 轮询等待条件成立（复用 jobs.test.mjs 的做法）。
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
// @AI-End A4n7P 20261119 Claude Code

// @AI-Begin Hy3wQ 20261119 Claude Code
/**
 * 起一个开启权限中继的任务，并写入一个待审批请求。
 * @param {object} registry 注册表。
 * @param {string} requestId 请求 id。
 * @returns {Promise<{ job: object, done: Promise<unknown> }>} 任务记录与完成 Promise。
 */
async function startRelayJobWithPending(registry, requestId) {
  const { job, done } = registry.startJob({ args: { task: 'relay', timeoutMs: 15000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  writeFileSync(path.join(job.relayDir, 'req-' + requestId + '.json'), JSON.stringify({
    requestId,
    toolName: 'Bash',
    input: { command: 'ls' },
    at: Date.now(),
  }), 'utf8');
  await waitUntil(() => registry.publicJob(job).pendingPermission, 3000, '待审批登记');
  return { job, done };
}

/**
 * 结束中继任务并等待收敛（清理中继目录、停止扫描定时器）。
 * @param {object} job 任务记录。
 * @param {Promise<unknown>} done 任务完成 Promise。
 * @returns {Promise<void>} 完成 Promise。
 */
async function closeRelayJob(job, done) {
  job.child.emit('exit', 0, null);
  job.child.emit('close', 0, null);
  await done;
}
// @AI-End Hy3wQ 20261119 Claude Code

/**
 * 造路由 options（claude 探测用桩）。
 * @param {object} registry 注册表。
 * @param {{ detection?: object, onDetect?: Function, onReset?: Function }} [options] 桩。
 * @returns {object} buildRoutes 入参。
 */
function makeRouteOptions(registry, options = {}) {
  const calls = [];
  const resets = [];
  return {
    registry,
    config: normalizeConfig({}, null),
    plugin: { name: 'dsh-claude-cli', version: '0.1.0' },
    detect: (args) => {
      calls.push(args);
      return options.detection ?? { found: true, path: 'C:/fake/claude.exe', version: '9.9.9', error: '', detectedAt: 1700000000000 };
    },
    resetDetect: () => {
      resets.push(Date.now());
    },
    __calls: calls,
    __resets: resets,
  };
}

/** 登记一个用例。 */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

console.log('routes.test.mjs');

test('writeJson 写出契约要求的响应头与 JSON body', () => {
  const res = makeRes();
  writeJson(res, 200, { ok: true, value: 1 });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(jsonOf(res), { ok: true, value: 1 });
});

test('writeJson 序列化失败 → 500 中文错误体', () => {
  const circular = {};
  circular.self = circular;
  const res = makeRes();
  writeJson(res, 200, circular);
  assert.equal(res.statusCode, 500);
  assert.equal(jsonOf(res).ok, false);
  assert.match(jsonOf(res).error, /响应序列化失败/);
});

test('isTrustedRequest 只认本机回环', () => {
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '127.0.0.1' })), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '::1' })), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '::ffff:127.0.0.1' })), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '192.168.1.9' })), false);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: null })), false);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '127.0.0.1', headers: { 'sec-fetch-site': 'cross-site' } })), false);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '127.0.0.1', headers: { 'sec-fetch-site': 'same-origin' } })), true);
});

// @AI-Begin Xk17qQ 20261217 Claude Code
test('isTrustedRequest 支持 trustedAddresses 白名单（精确 / CIDR / IPv6 / ::ffff: / cross-site）', () => {
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60' })), false);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60' }), ['100.73.254.60']), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60' }), ['100.64.0.0/10']), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '192.168.31.5' }), ['192.168.31.0/24']), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '192.168.32.1' }), ['192.168.31.0/24']), false);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: 'fd7a:115c:a1e0::1' }), ['FD7A:115C:A1E0::1']), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '::ffff:192.168.31.5' }), ['192.168.31.0/24']), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '::ffff:127.0.0.1' })), true);
  assert.equal(isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60' }), ['', 'bad-rule', 42]), false);
  assert.equal(
    isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60', headers: { 'sec-fetch-site': 'cross-site' } }), ['100.64.0.0/10']),
    false,
  );
  assert.equal(
    isTrustedRequest(makeReq({ remoteAddress: '100.73.254.60', headers: { 'sec-fetch-site': 'same-origin' } }), ['100.64.0.0/10']),
    true,
  );
});
// @AI-End Xk17qQ 20261217 Claude Code

// @AI-Begin Xk18rR 20261217 Claude Code
test('路由守卫使用 config.trustedAddresses 放行 / 拒绝（含 /config 多方法路由）', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  options.config = normalizeConfig({ trustedAddresses: ['100.64.0.0/10', 'fd7a:115c:a1e0::1'] }, null);
  const routes = buildRoutes(options);

  for (const suffix of ['/health', '/config']) {
    const route = routeOf(routes, suffix);

    const allowed = makeRes();
    await route.handler(makeReq({ url: ROUTE_PREFIX + suffix, remoteAddress: '100.73.254.60' }), allowed);
    assert.equal(allowed.statusCode, 200, suffix + ' 应放行白名单来源');

    const ipv6 = makeRes();
    await route.handler(makeReq({ url: ROUTE_PREFIX + suffix, remoteAddress: 'fd7a:115c:a1e0::1' }), ipv6);
    assert.equal(ipv6.statusCode, 200, suffix + ' 应放行白名单 IPv6');

    const denied = makeRes();
    await route.handler(makeReq({ url: ROUTE_PREFIX + suffix, remoteAddress: '192.168.31.5' }), denied);
    assert.equal(denied.statusCode, 403, suffix + ' 应拒绝非白名单来源');

    const crossSite = makeRes();
    await route.handler(makeReq({
      url: ROUTE_PREFIX + suffix,
      remoteAddress: '100.73.254.60',
      headers: { 'sec-fetch-site': 'cross-site' },
    }), crossSite);
    assert.equal(crossSite.statusCode, 403, suffix + ' 应拒绝 cross-site');
  }

  const postConfig = makeRes();
  await routeOf(routes, '/config').handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    remoteAddress: '100.73.254.60',
    body: JSON.stringify({ config: { model: 'x' } }),
  }), postConfig);
  assert.equal(postConfig.statusCode, 409, '放行后进入业务逻辑（无 configManager 返回 409）');
});
// @AI-End Xk18rR 20261217 Claude Code

// @AI-Begin Xk19sS 20261217 Claude Code
test('配置保存与克隆保留 trustedAddresses 且校验为字符串数组', async () => {
  const calls = [];
  const editor = {
    edit: async (entry, buildNext) => {
      calls.push({ entry, next: buildNext() });
    },
  };
  const ctx = {
    get: (name) => (name === 'configEditor' ? editor : undefined),
    fiber: { entry: { id: 'claude-cli' } },
  };
  const manager = createConfigManager({
    ctx,
    currentConfig: normalizeConfig({ trustedAddresses: ['100.73.254.60'] }, null),
    logger: null,
  });

  assert.deepEqual(manager.describe().config.trustedAddresses, ['100.73.254.60']);
  assert.deepEqual(manager.describe().defaults.trustedAddresses, []);

  const saved = await manager.save({ trustedAddresses: [' 192.168.31.0/24 ', 'fd7a:115c:a1e0::1'] });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.config.trustedAddresses, ['192.168.31.0/24', 'fd7a:115c:a1e0::1']);
  assert.deepEqual(calls[0].next.trustedAddresses, ['192.168.31.0/24', 'fd7a:115c:a1e0::1']);

  const untouched = await manager.save({ model: 'claude-opus-5' });
  assert.deepEqual(untouched.config.trustedAddresses, ['192.168.31.0/24', 'fd7a:115c:a1e0::1']);
  assert.deepEqual(calls[1].next.trustedAddresses, ['192.168.31.0/24', 'fd7a:115c:a1e0::1']);

  // 返回的是副本：改动结果不影响管理器内部状态
  saved.config.trustedAddresses.push('10.0.0.1');
  assert.deepEqual(manager.describe().config.trustedAddresses, ['192.168.31.0/24', 'fd7a:115c:a1e0::1']);

  await assert.rejects(manager.save({ trustedAddresses: '100.73.254.60' }), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /trustedAddresses/);
    return true;
  });
  await assert.rejects(manager.save({ trustedAddresses: ['ok', ''] }), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /trustedAddresses/);
    return true;
  });
});
// @AI-End Xk19sS 20261217 Claude Code

test('readJsonBody 解析合法 JSON / 空 body / 非法 JSON / 非对象 / 超限', async () => {
  assert.deepEqual(await readJsonBody(makeReq({ method: 'POST', body: '{"a":1}' })), { a: 1 });
  assert.deepEqual(await readJsonBody(makeReq({ method: 'POST' })), {});
  await assert.rejects(readJsonBody(makeReq({ method: 'POST', body: '{oops' })), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /不是合法 JSON/);
    return true;
  });
  await assert.rejects(readJsonBody(makeReq({ method: 'POST', body: '[1,2]' })), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /必须是 JSON 对象/);
    return true;
  });
  await assert.rejects(readJsonBody(makeReq({ method: 'POST', body: '{"a":1}' }), { maxBytes: 4 }), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /请求体过大/);
    return true;
  });
});

// @AI-Begin Ro8mT 20261118 Claude Code
// @AI-Begin Y2l5M 20261119 Claude Code
// @AI-Begin Rb5Cd 20261203 Claude Code
// @AI-Begin Nd7Hs 20261216 Claude Code
test('buildRoutes 注册 8 条 exact 路由', () => {
// @AI-End Nd7Hs 20261216 Claude Code
// @AI-End Rb5Cd 20261203 Claude Code
// @AI-End Y2l5M 20261119 Claude Code
// @AI-End Ro8mT 20261118 Claude Code
  const { registry } = makeRegistry();
  const routes = buildRoutes(makeRouteOptions(registry));
  assert.deepEqual(routes.map((route) => route.path), [
    ROUTE_PREFIX + '/health',
    ROUTE_PREFIX + '/state',
    ROUTE_PREFIX + '/cancel',
    // @AI-Begin Z3m6N 20261119 Claude Code
    ROUTE_PREFIX + '/permission',
    // @AI-End Z3m6N 20261119 Claude Code
    // @AI-Begin Ip7Wg 20261214 Claude Code
    ROUTE_PREFIX + '/permission-mode',
    // @AI-End Ip7Wg 20261214 Claude Code
    ROUTE_PREFIX + '/detect',
    // @AI-Begin Rv6nQ 20261118 Claude Code
    ROUTE_PREFIX + '/version',
    // @AI-End Rv6nQ 20261118 Claude Code
    // @AI-Begin Tg9Xc 20261216 Claude Code
    ROUTE_PREFIX + '/config',
    // @AI-End Tg9Xc 20261216 Claude Code
  ]);
  assert.ok(routes.every((route) => route.kind === 'exact' && typeof route.handler === 'function'));
});

test('GET /health 返回契约结构，探测带 claudePath override', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  options.config = normalizeConfig({ claudePath: 'C:/custom/claude.exe' }, null);
  const route = routeOf(buildRoutes(options), '/health');
  const res = makeRes();
  await route.handler(makeReq({ method: 'GET', url: ROUTE_PREFIX + '/health' }), res);
  assert.equal(res.statusCode, 200);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(typeof body.now, 'number');
  assert.deepEqual(body.plugin, { name: 'dsh-claude-cli', version: '0.1.0' });
  assert.deepEqual(Object.keys(body.claude), ['found', 'path', 'version', 'error', 'detectedAt']);
  assert.equal(body.claude.found, true);
  assert.deepEqual(Object.keys(body.config), [
    'model', 'effort', 'permissionMode', 'permissionPrompts',
    // @AI-Begin Rt4eZ 20261116 Claude Code
    'permissionRelay',
    // @AI-End Rt4eZ 20261116 Claude Code
    'timeoutMs',
    'warnTimeoutMs', 'warnIntervalMs', 'includePartialMessages', 'pollMs',
  ]);
  assert.deepEqual(body.jobs, { total: 0, running: 0 });
  assert.equal(options.__calls.length, 1);
  assert.equal(options.__calls[0].override, 'C:/custom/claude.exe');
});

test('GET /health 未找到 claude 时 error 为中文', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry, {
    detection: { found: false, path: '', version: '', error: '', detectedAt: 0 },
  });
  const res = makeRes();
  await routeOf(buildRoutes(options), '/health').handler(makeReq({ url: ROUTE_PREFIX + '/health' }), res);
  const body = jsonOf(res);
  assert.equal(body.claude.found, false);
  assert.match(body.claude.error, /未找到 Claude Code CLI/);
});

test('方法不符 → 405 + allow 头', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/health');
  const res = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/health' }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'GET');
  assert.equal(jsonOf(res).ok, false);
  assert.match(jsonOf(res).error, /只接受 GET/);
});

test('非回环地址 → 403', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/health');
  const res = makeRes();
  await route.handler(makeReq({ remoteAddress: '10.1.2.3', url: ROUTE_PREFIX + '/health' }), res);
  assert.equal(res.statusCode, 403);
  assert.match(jsonOf(res).error, /本机回环/);
});

test('GET /state 无任务 → selectedJobId null / events [] / next 0', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1' }), res);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.sessionId, 's1');
  assert.equal(body.selectedJobId, null);
  // @AI-Begin Rt5fA 20261116 Claude Code
  assert.equal(body.pendingPermission, null, '/state 必须带 pendingPermission 字段');
  // @AI-End Rt5fA 20261116 Claude Code
  assert.deepEqual(body.jobs, []);
  assert.deepEqual(body.events, []);
  assert.equal(body.next, 0);
  assert.equal(body.truncated, false);
});

test('GET /state 选中任务有 pendingPermission 时原样下发', async () => {
  // @AI-Begin Rt6gB 20261116 Claude Code
  const pendingPermission = { requestId: 'r1', toolName: 'Bash', reason: '需要执行命令', at: 1700000000000 };
  const record = { id: 'job_1a2b3c4d', ownerSessionId: 's1' };
  const registry = {
    getJob: (jobId) => (jobId === record.id ? record : null),
    latestJobFor: () => record,
    jobEvents: () => ({ events: [], next: 0, truncated: false }),
    listJobs: () => [],
    publicJob: () => ({ ...record, pendingPermission }),
  };
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1&jobId=' + record.id }), res);
  const body = jsonOf(res);
  assert.deepEqual(body.pendingPermission, pendingPermission);
  // @AI-End Rt6gB 20261116 Claude Code
});

test('GET /state 不带 sessionId → jobs 为空（不跨会话泄漏）', async () => {
  // @AI-Begin Rt9aV 20261113 DSH
  const { registry } = makeRegistry();
  await finishedJob(registry, [], { ownerSessionId: 's1', task: 'mine' });
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state' }), res);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.sessionId, '');
  assert.deepEqual(body.jobs, []);
  // @AI-End Rt9aV 20261113 DSH
});

test('GET /state 按 limit 截断并正确回传 next', async () => {
  const { registry } = makeRegistry();
  const lines = [];
  for (let index = 0; index < 4; index += 1) {
    lines.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 't' + index }] } }));
  }
  await finishedJob(registry, lines, { ownerSessionId: 's1' });
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');

  const first = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1&after=0&limit=2' }), first);
  const firstBody = jsonOf(first);
  assert.equal(firstBody.events.length, 2);
  assert.deepEqual(firstBody.events.map((event) => event.seq), [1, 2]);
  assert.equal(firstBody.next, 2);
  assert.equal(firstBody.truncated, false);
  assert.ok(firstBody.selectedJobId.startsWith('job_'));
  assert.equal(firstBody.jobs.length, 1);

  const second = makeRes();
  await route.handler(
    makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1&after=' + firstBody.next + '&limit=100' }),
    second,
  );
  const secondBody = jsonOf(second);
  assert.ok(secondBody.events.length > 0);
  assert.ok(secondBody.events.every((event) => event.seq > firstBody.next));
  assert.equal(secondBody.next, secondBody.events[secondBody.events.length - 1].seq);
  assert.deepEqual(secondBody.jobs[0], firstBody.jobs[0], 'JobSummary 结构稳定');
});

test('GET /state 环形缓冲越界 → truncated true', async () => {
  const { registry } = makeRegistry({ eventLimit: 5 });
  const lines = [];
  for (let index = 0; index < 9; index += 1) {
    lines.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 't' + index }] } }));
  }
  // @AI-Begin Rt1bW 20261113 DSH
  await finishedJob(registry, lines, { ownerSessionId: 's1' });
  // @AI-End Rt1bW 20261113 DSH
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1&after=0&limit=100' }), res);
  const body = jsonOf(res);
  assert.equal(body.truncated, true);
  assert.ok(body.events.length <= 5);
  assert.ok(body.events[0].seq > 1);
});

test('GET /state 非法 after/limit 回落默认值', async () => {
  const { registry } = makeRegistry();
  await finishedJob(registry, ['{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}']);
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?after=abc&limit=-3' }), res);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.truncated, false);
  assert.ok(Array.isArray(body.events));
});

test('GET /state 同会话显式 jobId 优先于最近任务', async () => {
  const { registry } = makeRegistry();
  const older = await finishedJob(registry, [], { ownerSessionId: 's1', task: 'older' });
  await finishedJob(registry, [], { ownerSessionId: 's1', task: 'newer' });
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(
    makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1&jobId=' + older.id }),
    res,
  );
  const body = jsonOf(res);
  assert.equal(body.selectedJobId, older.id);
  // @AI-Begin Rt2cX 20261113 DSH
  assert.equal(body.jobs.length, 2, '同会话两个任务都在列表里');
  assert.equal(body.jobs[0].label, 'newer', 'jobs 按 startedAt 倒序');
  // @AI-End Rt2cX 20261113 DSH
});

test('GET /state 跨会话 jobId 不可读（视为未选中）', async () => {
  // @AI-Begin Rt3dY 20261113 DSH
  const { registry } = makeRegistry();
  const other = await finishedJob(registry, ['{"type":"assistant","message":{"content":[{"type":"text","text":"secret"}]}}'], { ownerSessionId: 's1', task: 'other' });
  await finishedJob(registry, [], { ownerSessionId: 's2', task: 'mine' });
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s2&jobId=' + other.id }), res);
  const body = jsonOf(res);
  assert.equal(body.selectedJobId, null, '别的会话的 jobId 选不中');
  assert.deepEqual(body.events, [], '也拿不到它的事件');
  assert.equal(body.jobs.length, 1);
  assert.equal(body.jobs[0].label, 'mine');
  // @AI-End Rt3dY 20261113 DSH
});

test('GET /state 内部异常 → 500 中文错误体', async () => {
  const { registry } = makeRegistry();
  const broken = {
    ...registry,
    listJobs() {
      throw new Error('boom');
    },
  };
  const route = routeOf(buildRoutes(makeRouteOptions(broken)), '/state');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/state' }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(jsonOf(res).ok, false);
  assert.match(jsonOf(res).error, /\/state 处理失败：boom/);
});

test('POST /cancel 缺 jobId → 400', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/cancel');
  const res = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/cancel', body: '{}' }), res);
  assert.equal(res.statusCode, 400);
  assert.match(jsonOf(res).error, /缺少 jobId/);
});

test('POST /cancel 非法 JSON → 400', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/cancel');
  const res = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/cancel', body: '{bad' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(jsonOf(res).ok, false);
});

test('POST /cancel 不存在 → 404；已结束 → cancelled:false；运行中 → killed', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/cancel');

  const missing = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/cancel', body: '{"jobId":"job_00000000"}' }), missing);
  assert.equal(missing.statusCode, 404);
  assert.match(jsonOf(missing).error, /任务不存在/);

  const finished = await finishedJob(registry, []);
  const doneRes = makeRes();
  await route.handler(
    makeReq({ method: 'POST', url: ROUTE_PREFIX + '/cancel', body: JSON.stringify({ jobId: finished.id }) }),
    doneRes,
  );
  assert.deepEqual(jsonOf(doneRes), { ok: true, cancelled: false, status: 'completed' });

  const { job } = registry.startJob({ args: { task: 'running', timeoutMs: 5000 }, cwd: WORK_DIR });
  job.child.emit('spawn');
  const running = makeRes();
  await route.handler(
    makeReq({ method: 'POST', url: ROUTE_PREFIX + '/cancel', body: JSON.stringify({ jobId: job.id }) }),
    running,
  );
  assert.deepEqual(jsonOf(running), { ok: true, cancelled: true, status: 'killed' });
  await job.done;
});

// @AI-Begin Jz8mN 20261119 Claude Code
test('POST /permission 路由已注册且只接受 POST', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');
  const res = makeRes();
  await route.handler(makeReq({ method: 'GET', url: ROUTE_PREFIX + '/permission' }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');
  assert.equal(jsonOf(res).ok, false);
  assert.match(jsonOf(res).error, /只接受 POST/);
});
// @AI-End Jz8mN 20261119 Claude Code

// @AI-Begin Kq4vR 20261119 Claude Code
test('POST /permission 缺 jobId → 400 bad_request；非法 decision → 400 bad_decision', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');

  const missing = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/permission', body: '{}' }), missing);
  assert.equal(missing.statusCode, 400);
  assert.equal(jsonOf(missing).code, 'bad_request');
  assert.match(jsonOf(missing).error, /缺少 jobId/);

  const bad = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    body: JSON.stringify({ jobId: 'job_00000000', decision: 'maybe' }),
  }), bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(jsonOf(bad).code, 'bad_decision');
  assert.match(jsonOf(bad).error, /allow 或 deny/);
});
// @AI-End Kq4vR 20261119 Claude Code

// @AI-Begin Lw7sT 20261119 Claude Code
test('POST /permission 未知任务 → 404 job_not_found', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    body: JSON.stringify({ jobId: 'job_00000000', decision: 'allow' }),
  }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(jsonOf(res).code, 'job_not_found');
});
// @AI-End Lw7sT 20261119 Claude Code

// @AI-Begin Mn2pX 20261119 Claude Code
test('POST /permission 中继任务 allow → 200 且写入 dec-r1.json', async () => {
  const { registry } = makeRegistry({ permissionRelay: true });
  const { job, done } = await startRelayJobWithPending(registry, 'r1');
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');

  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    body: JSON.stringify({ jobId: job.id, requestId: 'r1', decision: 'allow' }),
  }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(jsonOf(res), { ok: true, requestId: 'r1', decision: 'allow' });
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(job.relayDir, 'dec-r1.json'), 'utf8')),
    { behavior: 'allow' },
  );
  assert.equal(registry.publicJob(job).pendingPermission, null);

  await closeRelayJob(job, done);
});
// @AI-End Mn2pX 20261119 Claude Code

// @AI-Begin Np6cV 20261119 Claude Code
test('POST /permission 同一请求再次提交 → 409 already_decided', async () => {
  const { registry } = makeRegistry({ permissionRelay: true });
  const { job, done } = await startRelayJobWithPending(registry, 'r1');
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');

  const first = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    body: JSON.stringify({ jobId: job.id, requestId: 'r1', decision: 'allow' }),
  }), first);
  assert.equal(first.statusCode, 200);

  const second = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    body: JSON.stringify({ jobId: job.id, requestId: 'r1', decision: 'deny' }),
  }), second);
  assert.equal(second.statusCode, 409);
  assert.equal(jsonOf(second).code, 'already_decided');
  assert.equal(jsonOf(second).ok, false);

  await closeRelayJob(job, done);
});
// @AI-End Np6cV 20261119 Claude Code

// @AI-Begin Ps9dY 20261119 Claude Code
test('POST /permission 跨站请求 → 403', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission',
    headers: { 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ jobId: 'job_00000000', decision: 'allow' }),
  }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(jsonOf(res).ok, false);
  assert.match(jsonOf(res).error, /本机回环/);
});
// @AI-End Ps9dY 20261119 Claude Code

test('POST /detect 先清缓存再强制探测，返回 claude 对象', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const route = routeOf(buildRoutes(options), '/detect');
  const res = makeRes();
  await route.handler(makeReq({ method: 'POST', url: ROUTE_PREFIX + '/detect' }), res);
  const body = jsonOf(res);
  assert.equal(res.statusCode, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(Object.keys(body.claude), ['found', 'path', 'version', 'error', 'detectedAt']);
  assert.equal(options.__resets.length, 1, '应先 resetClaudeCache');
  assert.equal(options.__calls.length, 1);
  assert.equal(options.__calls[0].force, true);
  assert.equal(body.claude.version, '9.9.9');
});

// @AI-Begin Km8vB 20261118 Claude Code
test('GET /version 复用 detect 的版本并透传 force', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry, {
    detection: { found: true, path: 'C:/fake/claude.exe', version: '2.1.323', error: '', detectedAt: 1700000000000 },
  });
  options.config = normalizeConfig({ claudePath: 'C:/custom/claude.exe' }, null);
  const checkCalls = [];
  options.checkVersion = async (args) => {
    checkCalls.push(args);
    return { current: args.current, latest: '2.1.327', hasUpdate: true, checkedAt: 1700000000001, error: '' };
  };
  const route = routeOf(buildRoutes(options), '/version');

  const plain = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/version' }), plain);
  assert.equal(plain.statusCode, 200);
  assert.equal(jsonOf(plain).current, '2.1.323', 'current 必须取自 detect 的 version');
  assert.equal(options.__calls.length, 1, '/version 只探测一次');
  assert.equal(options.__calls[0].override, 'C:/custom/claude.exe', '探测必须带 claudePath override');
  assert.deepEqual(checkCalls[0], { force: false, current: '2.1.323' });

  const forced = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/version?force=1' }), forced);
  assert.equal(options.__calls.length, 2, 'force 请求同样只探测一次');
  assert.equal(options.__calls[1].force, true, 'force 必须透传给 detect');
  assert.deepEqual(checkCalls[1], { force: true, current: '2.1.323' }, 'force 与 current 都要透传给 checkVersion');
  assert.equal(jsonOf(forced).current, '2.1.323');
});
// @AI-End Km8vB 20261118 Claude Code

// @AI-Begin Aa1Zz 20261203 Claude Code
test('GET /config 有 configManager 时返回 canSave/config/defaults', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const edits = [];
  const editor = {
    edit: async (entry, patch) => {
      edits.push({ entry, patch });
    },
  };
  const ctx = {
    get: (name) => (name === 'configEditor' ? editor : undefined),
    fiber: { entry: { id: 'claude-cli' } },
  };
  options.configManager = createConfigManager({ ctx, currentConfig: options.config, logger: null });

  const route = configRouteOf(buildRoutes(options), 'GET');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/config' }), res);
  assert.equal(res.statusCode, 200);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.canSave, true);
  assert.equal(body.config.permissionMode, 'bypassPermissions');
  assert.deepEqual(body.config.allowedTools, []);
  assert.equal(body.config.claudePath, '');
  assert.equal(body.defaults.maxJobs, 30);
  assert.equal(body.defaults.eventLimit, 5000);
  assert.deepEqual(body.defaults.allowedTools, []);
  assert.equal(edits.length, 0, '读取不应写盘');
});
// @AI-End Aa1Zz 20261203 Claude Code

// @AI-Begin Bb2Yy 20261203 Claude Code
test('GET /config 无 configManager 时返回 canSave:false 与完整回退配置', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const route = configRouteOf(buildRoutes(options), 'GET');
  const res = makeRes();
  await route.handler(makeReq({ url: ROUTE_PREFIX + '/config' }), res);
  assert.equal(res.statusCode, 200);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.canSave, false);
  assert.equal(body.config.permissionMode, 'bypassPermissions');
  assert.equal(body.config.pollMs, 900);
  assert.equal(body.defaults.maxJobs, 30);
});
// @AI-End Bb2Yy 20261203 Claude Code

// @AI-Begin Cc3Xx 20261203 Claude Code
test('POST /config 校验补丁并让 configEditor.edit 收到完整配置回调', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const calls = [];
  const editor = {
    edit: async (entry, buildNext) => {
      calls.push({ entry, buildNext, next: buildNext() });
    },
  };
  const ctx = {
    get: (name) => (name === 'configEditor' ? editor : undefined),
    fiber: { entry: { id: 'claude-cli' } },
  };
  options.configManager = createConfigManager({ ctx, currentConfig: options.config, logger: null });

  const route = configRouteOf(buildRoutes(options), 'POST');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({
      config: {
        model: 'claude-sonnet-5-5',
        effort: 'high',
        permissionRelay: true,
        timeoutMs: 120000,
        allowedTools: ['Bash', 'Read'],
      },
    }),
  }), res);
  assert.equal(res.statusCode, 200);
  const body = jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].entry, { id: 'claude-cli' });
  assert.equal(typeof calls[0].buildNext, 'function', 'configEditor 要求传回调');
  assert.equal(calls[0].next.model, 'claude-sonnet-5-5');
  assert.equal(calls[0].next.permissionMode, 'bypassPermissions', '未提交的配置必须保留');
  assert.equal(calls[0].next.timeoutMs, 120000);
  assert.deepEqual(calls[0].next.allowedTools, ['Bash', 'Read']);
  assert.equal(body.config.model, 'claude-sonnet-5-5');
  assert.equal(body.config.timeoutMs, 120000);
  assert.deepEqual(body.config.allowedTools, ['Bash', 'Read']);
});
// @AI-End Cc3Xx 20261203 Claude Code

// @AI-Begin Dd4Ww 20261203 Claude Code
test('POST /config 非法值 → 400 且中文原因，未知键一次性列出', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const calls = [];
  const editor = {
    edit: async (entry, patch) => {
      calls.push({ entry, patch });
    },
  };
  options.configManager = createConfigManager({
    ctx: {
      get: (name) => (name === 'configEditor' ? editor : undefined),
      fiber: { entry: { id: 'claude-cli' } },
    },
    currentConfig: options.config,
    logger: null,
  });
  const route = configRouteOf(buildRoutes(options), 'POST');

  const badEnum = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({ config: { effort: 'turbo' } }),
  }), badEnum);
  assert.equal(badEnum.statusCode, 400);
  assert.match(jsonOf(badEnum).error, /effort 只能是 low\/medium\/high\/xhigh\/max/);

  const badRange = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({ config: { pollMs: 100 } }),
  }), badRange);
  assert.equal(badRange.statusCode, 400);
  assert.equal(jsonOf(badRange).error, 'pollMs 必须是 200..60000 的整数');

  const unknown = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({ config: { a: 1, b: 2 } }),
  }), unknown);
  assert.equal(unknown.statusCode, 400);
  assert.equal(jsonOf(unknown).error, '不支持的配置项：a、b');

  const notObject = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({ config: [] }),
  }), notObject);
  assert.equal(notObject.statusCode, 400);
  assert.equal(jsonOf(notObject).error, '配置补丁必须是 JSON 对象');

  assert.equal(calls.length, 0, '校验失败绝不应写盘');
});
// @AI-End Dd4Ww 20261203 Claude Code

// @AI-Begin Ee5Vv 20261203 Claude Code
test('POST /config 无 configManager → 409 中文提示', async () => {
  const { registry } = makeRegistry();
  const options = makeRouteOptions(registry);
  const route = configRouteOf(buildRoutes(options), 'POST');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/config',
    body: JSON.stringify({ config: { model: 'x' } }),
  }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(jsonOf(res).error, '当前 profile 不支持保存插件配置（缺少 configEditor），请手工编辑 cordis.patch.yml');
});
// @AI-End Ee5Vv 20261203 Claude Code

// @AI-Begin Ff6Uu 20261203 Claude Code
test('createConfigManager 缺少 configEditor 时 canSave:false 且 save 抛 409', async () => {
  const options = makeRouteOptions(makeRegistry().registry);
  const manager = createConfigManager({
    ctx: { fiber: { entry: { id: 'claude-cli' } } },
    currentConfig: options.config,
    logger: null,
  });
  assert.equal(manager.canSave, false);
  assert.equal(manager.describe().canSave, false);
  await assert.rejects(manager.save({ model: 'x' }), (error) => {
    assert.equal(error.statusCode, 409);
    assert.match(error.message, /configEditor/);
    return true;
  });
});
// @AI-End Ff6Uu 20261203 Claude Code

// @AI-Begin Vz6Bn 20261217 Claude Code
test('createConfigManager 每次读取/保存时实时解析 configEditor，服务晚激活也能保存', async () => {
  let available = false;
  const calls = [];
  const editor = {
    edit: async (entry, buildNext) => {
      calls.push({ entry, next: buildNext() });
    },
  };
  const ctx = {
    get: (name) => (name === 'configEditor' && available ? editor : undefined),
    fiber: { entry: { id: 'claude-cli' } },
  };
  const manager = createConfigManager({
    ctx,
    currentConfig: normalizeConfig({}, null),
    logger: null,
  });

  assert.equal(manager.canSave, false);
  assert.equal(manager.describe().canSave, false);

  available = true;
  assert.equal(manager.canSave, true);
  assert.equal(manager.describe().canSave, true);

  const result = await manager.save({ permissionMode: 'acceptEdits', permissionRelay: true });
  assert.equal(result.ok, true);
  assert.equal(result.config.permissionMode, 'acceptEdits');
  assert.equal(result.config.permissionRelay, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].entry.id, 'claude-cli');
  assert.equal(calls[0].next.permissionMode, 'acceptEdits');
  assert.equal(calls[0].next.permissionRelay, true);

  const missingEntry = createConfigManager({
    ctx: { get: (name) => (name === 'configEditor' ? editor : undefined), fiber: {} },
    currentConfig: normalizeConfig({}, null),
    logger: null,
  });
  assert.equal(missingEntry.canSave, false);
  assert.equal(missingEntry.describe().canSave, false);

  const invalidEntry = createConfigManager({
    ctx: { get: (name) => (name === 'configEditor' ? editor : undefined), fiber: { entry: 'claude-cli' } },
    currentConfig: normalizeConfig({}, null),
    logger: null,
  });
  assert.equal(invalidEntry.canSave, false);
  assert.equal(invalidEntry.describe().canSave, false);
});
// @AI-End Vz6Bn 20261217 Claude Code

// @AI-Begin Uh4Yb 20261216 Claude Code
test('合并后的 /config 对非 GET/POST 方法返回 405，allow 头为 GET, POST', async () => {
  const { registry } = makeRegistry();
  const routes = buildRoutes(makeRouteOptions(registry));

  const deleteRes = makeRes();
  await configRouteOf(routes, 'DELETE').handler(makeReq({ method: 'DELETE', url: ROUTE_PREFIX + '/config' }), deleteRes);
  assert.equal(deleteRes.statusCode, 405);
  assert.equal(deleteRes.headers.allow, 'GET, POST');
  assert.match(jsonOf(deleteRes).error, /只接受 GET \/ POST 请求/);

  const putRes = makeRes();
  await configRouteOf(routes, 'PUT').handler(makeReq({ method: 'PUT', url: ROUTE_PREFIX + '/config' }), putRes);
  assert.equal(putRes.statusCode, 405);
  assert.equal(putRes.headers.allow, 'GET, POST');
});
// @AI-End Uh4Yb 20261216 Claude Code

// @AI-Begin Rb9xK 20261214 Claude Code
test('POST /permission-mode 成功切换会话级权限模式', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission-mode');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission-mode',
    body: JSON.stringify({ sessionId: 's1', permissionMode: 'manual' }),
  }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(jsonOf(res), { ok: true, sessionId: 's1', permissionMode: 'manual' });
  assert.equal(registry.sessionPermissionMode('s1'), 'manual');
});
// @AI-End Rb9xK 20261214 Claude Code

// @AI-Begin Tc8mQ 20261214 Claude Code
test('POST /permission-mode 缺少 sessionId / 非法模式 → 400', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission-mode');
  for (const body of [
    {},
    { sessionId: '  ' },
    { sessionId: 's1', permissionMode: 'nope' },
    { sessionId: 's1', permissionMode: 123 },
  ]) {
    const res = makeRes();
    await route.handler(makeReq({
      method: 'POST',
      url: ROUTE_PREFIX + '/permission-mode',
      body: JSON.stringify(body),
    }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(jsonOf(res).ok, false);
  }
});
// @AI-End Tc8mQ 20261214 Claude Code

// @AI-Begin Wd7nP 20261214 Claude Code
test('GET /permission-mode → 405 只接受 POST', async () => {
  const { registry } = makeRegistry();
  const route = routeOf(buildRoutes(makeRouteOptions(registry)), '/permission-mode');
  const res = makeRes();
  await route.handler(makeReq({ method: 'GET', url: ROUTE_PREFIX + '/permission-mode' }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');
  assert.equal(jsonOf(res).ok, false);
});
// @AI-End Wd7nP 20261214 Claude Code

// @AI-Begin Mr8zQ 20261214 Claude Code
test('POST /permission-mode 宿主不支持 setSessionPermissionMode → 409', async () => {
  const route = routeOf(buildRoutes(makeRouteOptions({})), '/permission-mode');
  const res = makeRes();
  await route.handler(makeReq({
    method: 'POST',
    url: ROUTE_PREFIX + '/permission-mode',
    body: JSON.stringify({ sessionId: 's1', permissionMode: 'manual' }),
  }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(jsonOf(res).ok, false);
});
// @AI-End Mr8zQ 20261214 Claude Code

// @AI-Begin Xe4tR 20261214 Claude Code
test('GET /state 返回会话级 permissionMode，且按会话隔离', async () => {
  const { registry } = makeRegistry();
  const stateRoute = routeOf(buildRoutes(makeRouteOptions(registry)), '/state');

  const before = makeRes();
  await stateRoute.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1' }), before);
  // @AI-Begin X3fQ2 20261216 Claude Code
  assert.equal(jsonOf(before).permissionMode, 'bypassPermissions');
  // @AI-End X3fQ2 20261216 Claude Code

  registry.setSessionPermissionMode('s1', 'plan');
  const after = makeRes();
  await stateRoute.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s1' }), after);
  assert.equal(jsonOf(after).permissionMode, 'plan');

  const other = makeRes();
  await stateRoute.handler(makeReq({ url: ROUTE_PREFIX + '/state?sessionId=s2' }), other);
  // @AI-Begin Y6gR7 20261216 Claude Code
  assert.equal(jsonOf(other).permissionMode, 'bypassPermissions');
  // @AI-End Y6gR7 20261216 Claude Code
});
// @AI-End Xe4tR 20261214 Claude Code

// @AI-Begin Rt8Gs 20261113 DSH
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
  console.error('\nroutes.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\nroutes.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Rt8Gs 20261113 DSH
// @AI-End Rt7Fs 20261113 DSH
