// @AI-Begin Vs2kT 20261118 Claude Code
/**
 * lib/version.js 与 `/version` 路由单测：版本比较、registry 查询、缓存与失败语义。
 *
 * 全部用注入的 `fetchImpl` / `checkVersion`，不发起真实网络请求。
 * 运行：node test/version.test.mjs
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildRoutes, INSTALL_COMMAND, ROUTE_PREFIX } from '../lib/routes.js';
import { checkLatestVersion, compareVersions, resetVersionCache } from '../lib/version.js';

/**
 * 造一个最小可用的假请求（仅 `/version` 需要方法与 URL）。
 * @param {string} url 请求路径。
 * @returns {object} 假 IncomingMessage。
 */
function makeReq(url) {
  return {
    method: 'GET',
    url,
    headers: { host: '127.0.0.1' },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

/**
 * 造一个记录响应的假 ServerResponse。
 * @returns {object} 假响应。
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
 * 造一个固定版本的假 fetch，并累计调用次数。
 * @param {string} version registry 返回的版本号。
 * @param {{ count: number }} counter 调用计数器。
 * @returns {Function} 假 fetch。
 */
function makeFetch(version, counter) {
  return async (url, init) => {
    counter.count += 1;
    assert.equal(url, 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest');
    assert.equal(init.headers.accept, 'application/json');
    return { ok: true, status: 200, json: async () => ({ version }) };
  };
}

test('compareVersions 比较数字段并忽略预发布后缀', () => {
  assert.equal(compareVersions('2.1.327', '2.1.323'), 1);
  assert.equal(compareVersions('2.1.323', '2.1.327'), -1);
  assert.equal(compareVersions('2.1.327', '2.1.327'), 0);
  assert.equal(compareVersions('2.1.327-beta.1', '2.1.327'), 0);
  assert.equal(compareVersions('', '0.0.1'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
});

test('checkLatestVersion 有新版本时返回 hasUpdate=true', async () => {
  resetVersionCache();
  const counter = { count: 0 };
  const result = await checkLatestVersion({
    current: '1.0.0',
    fetchImpl: makeFetch('9.9.9', counter),
  });
  assert.equal(counter.count, 1);
  assert.equal(result.current, '1.0.0');
  assert.equal(result.latest, '9.9.9');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.source, 'npm');
  assert.equal(result.error, '');
  assert.equal(typeof result.checkedAt, 'number');
});

test('checkLatestVersion 查询失败不抛错且 error 非空', async () => {
  resetVersionCache();
  const result = await checkLatestVersion({
    current: '1.0.0',
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(result.hasUpdate, false);
  assert.equal(result.latest, '');
  assert.equal(result.current, '1.0.0');
  assert.equal(result.source, 'npm');
  assert.ok(result.error !== '');
  assert.match(result.error, /失败/);
});

test('checkLatestVersion 命中 6 小时缓存，force=true 跳过缓存', async () => {
  resetVersionCache();
  const counter = { count: 0 };
  const fetchImpl = makeFetch('9.9.9', counter);
  await checkLatestVersion({ current: '1.0.0', fetchImpl });
  await checkLatestVersion({ current: '1.0.0', fetchImpl });
  assert.equal(counter.count, 1, '缓存窗口内第二次调用不应再请求 registry');
  await checkLatestVersion({ current: '1.0.0', fetchImpl, force: true });
  assert.equal(counter.count, 2, 'force=true 必须重新请求 registry');
});

test('GET /version 返回 installCommand 与完整字段，并透传 force', async () => {
  const calls = [];
  const routes = buildRoutes({
    registry: {},
    config: {},
    plugin: { name: 'dsh-claude-cli', version: '0.3.0' },
    // @AI-Begin Mp9cR 20261118 Claude Code
    // /version 改为复用 detect 的探测结果：注入桩，避免测试真的去执行本机 claude。
    detect: () => ({ found: true, path: 'C:/fake/claude.exe', version: '2.1.323', error: '', detectedAt: 1700000000000 }),
    // @AI-End Mp9cR 20261118 Claude Code
    checkVersion: async (args) => {
      calls.push(args);
      return {
        current: '2.1.323',
        latest: '2.1.327',
        hasUpdate: true,
        checkedAt: 1700000000000,
        source: 'npm',
        error: '',
      };
    },
  });
  const route = routes.find((item) => item.path === ROUTE_PREFIX + '/version');
  assert.ok(route, '缺少 /version 路由');
  assert.equal(route.kind, 'exact');

  const res = makeRes();
  await route.handler(makeReq(ROUTE_PREFIX + '/version?force=1'), res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body), [
    'ok', 'now', 'current', 'latest', 'hasUpdate', 'checkedAt', 'installCommand',
  ]);
  assert.equal(body.ok, true);
  assert.equal(body.current, '2.1.323');
  assert.equal(body.latest, '2.1.327');
  assert.equal(body.hasUpdate, true);
  assert.equal(body.checkedAt, 1700000000000);
  assert.equal(typeof body.now, 'number');
  assert.equal(body.installCommand, INSTALL_COMMAND);
  assert.equal(INSTALL_COMMAND, 'npm i -g @anthropic-ai/claude-code@latest');
  // @AI-Begin Nq2sV 20261118 Claude Code
  // current 由 detect 的 version 透传，force 仍原样透传。
  assert.deepEqual(calls, [{ force: true, current: '2.1.323' }]);
  // @AI-End Nq2sV 20261118 Claude Code
});

test('GET /version 查询失败仍 ok=true 并带 error', async () => {
  const routes = buildRoutes({
    registry: {},
    config: {},
    plugin: { name: 'dsh-claude-cli', version: '0.3.0' },
    // @AI-Begin Pr7uW 20261118 Claude Code
    // 同上：注入探测桩，测试不触碰真实 claude。
    detect: () => ({ found: true, path: 'C:/fake/claude.exe', version: '2.1.323', error: '', detectedAt: 1700000000000 }),
    // @AI-End Pr7uW 20261118 Claude Code
    checkVersion: async () => ({
      current: '2.1.323',
      latest: '',
      hasUpdate: false,
      checkedAt: 1700000000000,
      source: 'npm',
      error: '查询 npm 最新版本失败：网络不可用',
    }),
  });
  const res = makeRes();
  await routes.find((item) => item.path === ROUTE_PREFIX + '/version').handler(
    makeReq(ROUTE_PREFIX + '/version'),
    res,
  );
  const body = JSON.parse(res.body);
  assert.equal(res.statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.hasUpdate, false);
  assert.match(body.error, /网络不可用/);
});
// @AI-End Vs2kT 20261118 Claude Code
