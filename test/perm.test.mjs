// @AI-Begin Tp1Aa 20261116 Claude Code
/**
 * lib/perm-server.mjs 单测：直接 spawn MCP stdio server，覆盖 initialize / tools/list /
 * tools/call（allow、deny、超时、通道不可用）与未知方法。
 *
 * 运行：node test/perm.test.mjs
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** MCP server 脚本绝对路径。 */
const SERVER_PATH = fileURLToPath(new URL('../lib/perm-server.mjs', import.meta.url));

/** @type {{ name: string, message: string }[]} */
const failures = [];
let passed = 0;

/** 本次用例创建的临时中继目录（结束时统一清理）。 */
const tempDirs = [];
// @AI-End Tp1Aa 20261116 Claude Code

// @AI-Begin Tp2Bb 20261116 Claude Code
/**
 * 建一个临时中继目录。
 * @returns {string} 目录绝对路径。
 */
function makeRelayDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cccli-perm-test-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * 启动一个 MCP server 客户端。
 * @param {object} [envOverride] 追加的环境变量。
 * @returns {{ request: Function, notify: Function, stop: Function, stderrOf: Function }} 客户端。
 */
function startServer(envOverride = {}) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: process.cwd(),
    env: { ...process.env, ...envOverride },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let buffer = '';
  let stderr = '';
  let nextId = 1;

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    }
  });

  return {
    /**
     * 发一个 JSON-RPC 请求并等响应。
     * @param {string} method 方法名。
     * @param {object} [params] 参数。
     * @returns {Promise<object>} 响应消息。
     */
    request(method, params) {
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        const timer = setTimeout(() => {
          if (pending.delete(id)) reject(new Error(method + ' 无响应'));
        }, 8000);
        if (typeof timer.unref === 'function') timer.unref();
      });
    },
    /**
     * 发一条通知（不需要响应）。
     * @param {string} method 方法名。
     * @param {object} [params] 参数。
     * @returns {void}
     */
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
    /**
     * 关闭 server。
     * @returns {Promise<void>} 退出 Promise。
     */
    stop() {
      return new Promise((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 1000);
        if (typeof timer.unref === 'function') timer.unref();
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          child.stdin.end();
          child.kill();
        } catch {
          resolve();
        }
      });
    },
    /**
     * 读取 server 的 stderr（诊断用）。
     * @returns {string} stderr 文本。
     */
    stderrOf() {
      return stderr;
    },
  };
}

/**
 * 轮询等待 MCP server 写出请求文件。
 * @param {string} dir 中继目录。
 * @param {number} [ms] 超时毫秒数。
 * @returns {Promise<object>} 解析后的请求对象。
 */
function waitForRequest(dir, ms = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let names = [];
      try {
        names = readdirSync(dir).filter((name) => /^req-.+\.json$/.test(name));
      } catch {
        names = [];
      }
      if (names.length > 0) {
        try {
          resolve(JSON.parse(readFileSync(path.join(dir, names[0]), 'utf8')));
        } catch (error) {
          reject(error);
        }
        return;
      }
      if (Date.now() - started > ms) {
        reject(new Error('等待 req-*.json 超时'));
        return;
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

/** 登记一个用例。 */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}
// @AI-End Tp2Bb 20261116 Claude Code

// @AI-Begin Tp3Cc 20261116 Claude Code
console.log('perm.test.mjs');

test('initialize 返回 MCP 协议版本与 serverInfo', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(response.jsonrpc, '2.0');
    assert.deepEqual(response.result, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'dsh-claude-cli-perm', version: '0.1.0' },
    });
  } finally {
    await server.stop();
  }
});

test('ping 返回空结果', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('ping');
    assert.deepEqual(response.result, {});
  } finally {
    await server.stop();
  }
});

test('notifications/initialized 不回包且不影响后续请求', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    server.notify('notifications/initialized', {});
    const response = await server.request('ping');
    assert.deepEqual(response.result, {});
  } finally {
    await server.stop();
  }
});

test('tools/list 只暴露 approve 且 schema 符合契约', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('tools/list');
    assert.equal(response.result.tools.length, 1);
    const tool = response.result.tools[0];
    assert.equal(tool.name, 'approve');
    assert.equal(
      tool.description,
      'Ask the DSH main task to authorize a Claude Code tool use. Always call this when a tool needs approval.',
    );
    assert.deepEqual(tool.inputSchema.required, ['tool_name']);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ['tool_name', 'input', 'tool_use_id', 'reason']);
  } finally {
    await server.stop();
  }
});
// @AI-End Tp3Cc 20261116 Claude Code

// @AI-Begin Tp4Dd 20261116 Claude Code
test('tools/call allow：写 req 后由决定文件返回 allow', async () => {
  const dir = makeRelayDir();
  const server = startServer({ CCCLI_RELAY_DIR: dir });
  try {
    const call = server.request('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1', reason: '需要执行命令' },
    });
    const request = await waitForRequest(dir);
    // @AI-Begin D1p5T 20261119 Claude Code
    // 请求文件必须带上本侧等待上限，主任务据此计算过期时间
    const reqFiles = readdirSync(dir).filter((name) => /^req-.+\.json$/.test(name));
    assert.equal(reqFiles.length, 1);
    const payload = JSON.parse(readFileSync(path.join(dir, reqFiles[0]), 'utf8'));
    assert.equal(typeof payload.timeoutMs, 'number');
    assert.ok(payload.timeoutMs > 0);
    // @AI-End D1p5T 20261119 Claude Code
    assert.equal(request.toolName, 'Bash');
    assert.deepEqual(request.input, { command: 'ls' });
    assert.equal(request.toolUseId, 'toolu_1');
    assert.equal(request.reason, '需要执行命令');
    writeFileSync(
      path.join(dir, 'dec-' + request.requestId + '.json'),
      JSON.stringify({ behavior: 'allow', updatedInput: { command: 'ls -la' } }),
      'utf8',
    );
    const response = await call;
    assert.equal(response.result.isError, false);
    assert.deepEqual(JSON.parse(response.result.content[0].text), {
      behavior: 'allow',
      updatedInput: { command: 'ls -la' },
    });
  } finally {
    await server.stop();
  }
});

test('tools/call deny：决定原样 JSON 化返回', async () => {
  const dir = makeRelayDir();
  const server = startServer({ CCCLI_RELAY_DIR: dir });
  try {
    const call = server.request('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Write', input: { file_path: 'a.txt' } },
    });
    const request = await waitForRequest(dir);
    writeFileSync(
      path.join(dir, 'dec-' + request.requestId + '.json'),
      JSON.stringify({ behavior: 'deny', message: '不允许写文件' }),
      'utf8',
    );
    const response = await call;
    assert.equal(response.result.isError, false);
    assert.deepEqual(JSON.parse(response.result.content[0].text), {
      behavior: 'deny',
      message: '不允许写文件',
    });
  } finally {
    await server.stop();
  }
});
// @AI-End Tp4Dd 20261116 Claude Code

// @AI-Begin Tp5Ee 20261116 Claude Code
test('tools/call 超时 → 默认拒绝且 isError=true', async () => {
  const dir = makeRelayDir();
  const server = startServer({
    CCCLI_RELAY_DIR: dir,
    CCCLI_RELAY_TIMEOUT_MS: '300',
    CCCLI_RELAY_POLL_MS: '50',
  });
  try {
    const response = await server.request('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Bash' },
    });
    assert.equal(response.result.isError, true);
    assert.deepEqual(JSON.parse(response.result.content[0].text), {
      behavior: 'deny',
      message: '审批超时/通道不可用',
    });
  } finally {
    await server.stop();
  }
});

test('中继目录不可用 → 默认拒绝且 isError=true', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: '' });
  try {
    const response = await server.request('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Bash' },
    });
    assert.equal(response.result.isError, true);
    assert.deepEqual(JSON.parse(response.result.content[0].text), {
      behavior: 'deny',
      message: '审批超时/通道不可用',
    });
  } finally {
    await server.stop();
  }
});

test('未知方法 → JSON-RPC -32601', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('resources/list');
    assert.equal(response.error.code, -32601);
    assert.match(response.error.message, /未知方法/);
  } finally {
    await server.stop();
  }
});

test('未知工具 → JSON-RPC -32602', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('tools/call', { name: 'other', arguments: {} });
    assert.equal(response.error.code, -32602);
    assert.match(response.error.message, /未知工具/);
  } finally {
    await server.stop();
  }
});
test('决定文件格式非法 → 默认拒绝且 isError=true', async () => {
  const dir = makeRelayDir();
  const server = startServer({ CCCLI_RELAY_DIR: dir, CCCLI_RELAY_POLL_MS: '50' });
  try {
    const call = server.request('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Bash' },
    });
    const request = await waitForRequest(dir);
    writeFileSync(path.join(dir, 'dec-' + request.requestId + '.json'), 'not-json', 'utf8');
    const response = await call;
    assert.equal(response.result.isError, true);
    const decision = JSON.parse(response.result.content[0].text);
    assert.equal(decision.behavior, 'deny');
    assert.match(decision.message, /格式非法/);
  } finally {
    await server.stop();
  }
});
test('缺少 tool_name → JSON-RPC -32602', async () => {
  const server = startServer({ CCCLI_RELAY_DIR: makeRelayDir() });
  try {
    const response = await server.request('tools/call', { name: 'approve', arguments: {} });
    assert.equal(response.error.code, -32602);
    assert.match(response.error.message, /缺少 tool_name/);
  } finally {
    await server.stop();
  }
});
// @AI-End Tp5Ee 20261116 Claude Code

// @AI-Begin Tp6Ff 20261116 Claude Code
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

for (const dir of tempDirs) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不影响用例结论
  }
}

if (failures.length > 0) {
  console.error('\nperm.test.mjs 失败 ' + failures.length + ' 个：');
  for (const failure of failures) console.error(' - ' + failure.name + '：' + failure.message);
  process.exit(1);
}
console.log('\nperm.test.mjs 全部通过（' + passed + ' 个用例）');
// @AI-End Tp6Ff 20261116 Claude Code
