// @AI-Begin Ee3Ts 20261113 DSH
/**
 * 端到端自测：真实调用本机 Claude Code CLI（claude.exe）跑一条最小任务。
 *
 * 覆盖链路：detectClaude → createJobRegistry → 真实 spawn claude -p → parse 行解析/事件翻译 →
 * 事件环形缓冲 → JobSummary → 工具返回文本（buildResultText）。
 *
 * 本机沙箱限制：从 node 进程创建**管道**（stdio: 'pipe'）会被拒（spawn EPERM），
 * 因此这里用「文件描述符捕获」代替管道——claude 的真实 stdout/stderr 重定向到临时文件，
 * 退出后把文件内容按跨行边界切成多个 chunk 喂给假子进程的 PassThrough，
 * 既完成真实运行，也顺带覆盖「跨 chunk 拆行」的解析路径。生产代码仍走管道（jobs.js 未改）。
 *
 * 不依赖任何工具调用（本机 Bash/PowerShell 可能 EPERM），只让模型回一句话。
 * 运行：node test/e2e.mjs
 */

import assert from 'node:assert/strict';
import { spawn as realSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { detectClaude } from '../lib/cli.js';
import { createJobRegistry, publicConfig } from '../lib/jobs.js';
import { buildResultText } from '../lib/tool.js';

const TASK = '只回复两个字：收到';
const TIMEOUT_MS = 120000;

/**
 * 打印一行带前缀的日志。
 * @param {string} message 内容。
 * @returns {void}
 */
function log(message) {
  console.log('[e2e] ' + message);
}

/**
 * 把整段文本按「换行边界」切成两块，用于覆盖跨 chunk 拆行。
 * @param {string} text 完整输出。
 * @returns {string[]} 分块。
 */
function splitChunks(text) {
  if (text.length < 3) return text === '' ? [] : [text];
  const middle = text.length >> 1;
  const boundary = text.indexOf('\n', middle);
  if (boundary < 0 || boundary >= text.length - 1) return [text];
  return [text.slice(0, boundary + 1), text.slice(boundary + 1)];
}

/**
 * 生成「文件捕获」版 spawn：真实子进程写文件，退出后把内容喂给假子进程流。
 *
 * @param {{ outPath: string, errPath: string }} capture 输出文件路径。
 * @returns {(command: string, argv: string[], options: object) => object} 可注入 jobs 的 spawn 实现。
 */
function createCaptureSpawn(capture) {
  return function captureSpawn(command, argv, options) {
    const outFd = openSync(capture.outPath, 'a');
    const errFd = openSync(capture.errPath, 'a');
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;

    const proc = realSpawn(command, argv, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', outFd, errFd],
    });
    child.pid = proc.pid;
    child.kill = (signal = 'SIGTERM') => {
      child.killed = true;
      try {
        proc.kill(signal);
      } catch {
        // 进程已退出：忽略。
      }
      return true;
    };

    proc.on('error', (error) => child.emit('error', error));
    proc.on('exit', (code, signal) => {
      try {
        closeSync(outFd);
        closeSync(errFd);
      } catch {
        // 已关闭：忽略。
      }
      let out = '';
      let err = '';
      try {
        out = readFileSync(capture.outPath, 'utf8');
        err = readFileSync(capture.errPath, 'utf8');
      } catch (error) {
        log('读取捕获文件失败：' + (error?.message ?? String(error)));
      }
      // 真实输出按块回放：先写数据，再 end，最后通知退出（顺序与真实子进程一致）。
      for (const chunk of splitChunks(out)) child.stdout.write(chunk);
      if (err !== '') child.stderr.write(err);
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => {
        child.emit('exit', code, signal ?? null);
        child.emit('close', code, signal ?? null);
      });
    });

    setImmediate(() => child.emit('spawn'));
    return child;
  };
}

/**
 * 主流程。
 * @returns {Promise<number>} 进程退出码。
 */
async function main() {
  const detection = detectClaude({ force: true });
  log('claude found=' + detection.found + ' path=' + (detection.path || '(空)') + ' version=' + (detection.version || '(未知)'));
  if (detection.found !== true) {
    log('跳过 e2e：未找到 Claude Code CLI → ' + detection.error);
    return 0;
  }

  const workDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-claude-cli-e2e-'));
  const capture = {
    outPath: path.join(workDir, '.claude-stdout.jsonl'),
    errPath: path.join(workDir, '.claude-stderr.log'),
  };
  const registry = createJobRegistry({
    config: {
      claudePath: detection.path,
      permissionMode: 'acceptEdits',
      timeoutMs: TIMEOUT_MS,
      eventLimit: 5000,
    },
    logger: { warn: (message) => log('warn: ' + message) },
    spawnImpl: createCaptureSpawn(capture),
  });
  log('config=' + JSON.stringify(publicConfig(registry.config)));
  log('cwd=' + workDir);
  log('task=' + TASK);

  const startedAt = Date.now();
  const { job, done } = registry.startJob({
    args: { task: TASK, timeoutMs: TIMEOUT_MS, permissionMode: 'acceptEdits' },
    cwd: workDir,
    ownerSessionId: 'e2e-session',
  });
  log('job=' + job.id + ' pid=' + (job.child?.pid ?? '(未启动)'));

  /** 等完成（带 +10s 兜底，防止测试挂住）。 */
  const guard = new Promise((resolve, reject) => {
    setTimeout(
      () => reject(new Error('e2e 兜底超时：任务 ' + (TIMEOUT_MS + 10000) + 'ms 内未结束')),
      TIMEOUT_MS + 10000,
    );
  });
  const summary = await Promise.race([done, guard]);
  const elapsed = Date.now() - startedAt;

  const record = registry.getJob(job.id);
  const types = record.events.map((event) => event.type);
  const counts = {};
  for (const type of types) counts[type] = (counts[type] ?? 0) + 1;
  const rawLines = readFileSync(capture.outPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const rawTypes = rawLines.map((line) => {
    try {
      const parsed = JSON.parse(line);
      return parsed.subtype ? parsed.type + '/' + parsed.subtype : parsed.type;
    } catch {
      return 'BAD_JSON';
    }
  });

  log('--- CLI 原始行类型 ---');
  log(rawTypes.join(' → '));
  log('--- 事件类型序列 ---');
  log(types.join(' → '));
  log('--- 事件计数 ---');
  log(JSON.stringify(counts));
  log('--- JobSummary ---');
  log(JSON.stringify(summary, null, 2));
  log('--- 工具返回文本 ---');
  log(buildResultText(summary, record));

  // 断言：事件覆盖（契约 §4）
  for (const expected of ['status', 'init', 'text', 'result']) {
    assert.ok(types.includes(expected), '事件序列缺少 ' + expected + '，实际：' + types.join(','));
  }
  assert.equal(record.events[0].type, 'status');
  assert.equal(record.events[0].status, 'starting');
  const initEvent = record.events.find((event) => event.type === 'init');
  assert.equal(initEvent.cwd, workDir);
  assert.equal(typeof initEvent.sessionId, 'string');
  assert.ok(initEvent.sessionId !== '');
  assert.ok(Array.isArray(initEvent.tools));
  const resultEvent = record.events.find((event) => event.type === 'result');
  assert.equal(typeof resultEvent.costUsd, 'number');
  assert.equal(typeof resultEvent.durationMs, 'number');
  assert.equal(typeof resultEvent.numTurns, 'number');
  const textEvent = record.events.find((event) => event.type === 'text');
  assert.ok(textEvent.text.includes('收到'), 'text 事件应包含「收到」，实际：' + JSON.stringify(textEvent.text));

  // 断言：JobSummary 完整（契约 §3，18 字段）且成功
  assert.deepEqual(Object.keys(summary), [
    'id', 'label', 'task', 'cwd', 'model', 'permissionMode', 'status', 'claudeSessionId',
    'startedAt', 'finishedAt', 'exitCode', 'costUsd', 'numTurns', 'durationMs', 'error',
    'eventCount', 'lastSeq', 'hasResult',
  ]);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.hasResult, true);
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.cwd, path.resolve(workDir));
  assert.equal(summary.permissionMode, 'acceptEdits');
  assert.equal(summary.claudeSessionId, initEvent.sessionId);
  assert.ok(summary.eventCount > 0);
  assert.equal(summary.eventCount, record.events.length + record.baseSeq);
  assert.equal(summary.error, '');

  const resultText = String(record.resultText ?? '');
  assert.ok(resultText.includes('收到'), '返回文本应包含「收到」，实际：' + JSON.stringify(resultText));

  const seqs = record.events.map((event) => event.seq);
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1), 'seq 应从 1 单调递增');

  log('--- 结论 ---');
  log('status=' + summary.status
    + ' cost=$' + Number(summary.costUsd).toFixed(4)
    + ' turns=' + summary.numTurns
    + ' claudeDurationMs=' + summary.durationMs
    + ' 实际耗时=' + elapsed + 'ms');
  log('PASS');

  registry.shutdown();
  rmSync(workDir, { recursive: true, force: true });
  return 0;
}

// @AI-Begin Ee4Us 20261113 DSH
main()
  .then((code) => {
    process.exit(code);
  })
  .catch((error) => {
    console.error('[e2e] FAIL：' + (error?.stack ?? error?.message ?? String(error)));
    process.exit(1);
  });
// @AI-End Ee4Us 20261113 DSH
// @AI-End Ee3Ts 20261113 DSH
