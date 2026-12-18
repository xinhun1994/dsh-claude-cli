// @AI-Begin Cl5vN 20261113 DSH
/**
 * claude CLI 可执行文件的探测与版本探测。
 *
 * 关键约束：Node 在 Windows 上 spawn `.cmd` 必须经过 shell，参数会被重新拼接（有注入与引号
 * 风险）。因此这里优先解析出真正的可执行文件（`@anthropic-ai/claude-code/bin/claude.exe`），
 * 只把「能直接 spawn 的文件」交给运行器；只剩 `.cmd` 时给出可操作的报错。
 */

import { existsSync, statSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

import { messageOf } from './text.js';

/** Windows 上 npm 全局 shim 指向的真实二进制相对路径。 */
const WIN_BIN_SUFFIX = path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');

/** 探测结果缓存（版本探测要起进程，约 1s，不做无谓重复）。 */
let cached = null;

/**
 * 判断路径是否是可直接 spawn 的可执行文件（Windows 只看 .exe）。
 * @param {string} file 绝对路径。
 * @param {string} platform Node 平台名。
 * @returns {boolean} 可直接执行返回 true。
 */
function isDirectExecutable(file, platform) {
  try {
    if (!existsSync(file)) return false;
    const stat = statSync(file);
    if (stat.isDirectory()) return false;
    if (platform === 'win32') return /\.exe$/i.test(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 用 `where` / `which` 列出 PATH 上的 claude 候选。
 * @param {string} platform Node 平台名。
 * @returns {string[]} 候选路径。
 */
function pathCandidates(platform) {
  const lister = platform === 'win32' ? 'where' : 'which';
  try {
    const output = execFileSync(lister, ['claude'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return String(output)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '');
  } catch {
    return [];
  }
}

/**
 * 常见安装位置（PATH 没配时兜底）。
 * @param {string} platform Node 平台名。
 * @param {NodeJS.ProcessEnv} env 环境变量。
 * @returns {string[]} 候选路径。
 */
function wellKnownCandidates(platform, env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const list = [];
  if (platform === 'win32') {
    const npmDir = env.APPDATA ? path.join(env.APPDATA, 'npm') : '';
    if (npmDir !== '') {
      list.push(path.join(npmDir, WIN_BIN_SUFFIX));
      list.push(path.join(npmDir, 'claude.cmd'));
    }
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe'));
  } else {
    list.push(path.join(home, '.local', 'bin', 'claude'));
    list.push('/usr/local/bin/claude');
    list.push('/usr/bin/claude');
  }
  return list;
}

/**
 * 把任意候选（可能是 shim）规范化成可直接 spawn 的可执行文件。
 * @param {string} candidate 候选路径。
 * @param {string} platform Node 平台名。
 * @returns {string} 可执行文件路径；无法规范化返回空串。
 */
function normalizeCandidate(candidate, platform) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return '';
  const file = candidate.trim().replace(/^"(.*)"$/, '$1');
  const dir = path.dirname(file);
  const base = path.basename(file).toLowerCase();
  if (platform === 'win32') {
    if (/\.exe$/.test(base) && isDirectExecutable(file, platform)) return file;
    // `claude.cmd` / `claude.ps1` / `claude` 一律解析到同目录的真实二进制。
    const sibling = path.join(dir, WIN_BIN_SUFFIX);
    if (isDirectExecutable(sibling, platform)) return sibling;
    return '';
  }
  return isDirectExecutable(file, platform) ? file : '';
}

/**
 * 探测 claude 版本号。
 * @param {string} file 可执行文件路径。
 * @returns {{ version: string, error: string }} 版本与错误。
 */
function probeVersion(file) {
  try {
    const result = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    const text = String(result.stdout || '') + String(result.stderr || '');
    const match = text.match(/(\d+\.\d+\.\d+)/);
    if (match !== null) return { version: match[1], error: '' };
    return { version: '', error: '无法解析 claude --version 输出：' + (text.trim().slice(0, 200) || '(空)') };
  } catch (error) {
    return { version: '', error: 'claude --version 执行失败：' + messageOf(error) };
  }
}

/**
 * 探测 claude 可执行文件。
 *
 * @param {{ override?: string, env?: NodeJS.ProcessEnv, platform?: string, force?: boolean }} [options]
 *   `override` 为配置里的显式路径；`force` 为 true 时忽略缓存重新探测。
 * @returns {{ found: boolean, path: string, version: string, error: string, detectedAt: number, candidates: string[] }}
 *   探测结果；`found=false` 时 `error` 是可直接展示给用户的中文说明。
 */
export function detectClaude(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const override = typeof options.override === 'string' ? options.override.trim() : '';
  const force = options.force === true;
  const now = Date.now();
  if (force !== true && cached !== null && cached.override === override && now - cached.detectedAt < 60000) {
    return cached.result;
  }

  const tried = [];
  const ordered = [];
  if (override !== '') ordered.push(override);
  if (typeof env.CLAUDE_CLI_PATH === 'string' && env.CLAUDE_CLI_PATH.trim() !== '') ordered.push(env.CLAUDE_CLI_PATH.trim());
  for (const item of pathCandidates(platform)) ordered.push(item);
  for (const item of wellKnownCandidates(platform, env)) ordered.push(item);

  let resolved = '';
  for (const candidate of ordered) {
    tried.push(candidate);
    const normalized = normalizeCandidate(candidate, platform);
    if (normalized !== '') {
      resolved = normalized;
      break;
    }
  }

  if (resolved === '') {
    const hint = override !== '' ? '（配置的 claudePath 无法直接执行）' : '';
    const result = {
      found: false,
      path: '',
      version: '',
      error: '未找到 claude 可执行文件' + hint + '：请安装 `npm i -g @anthropic-ai/claude-code`，'
        + '或在插件配置里把 claudePath 指向 `@anthropic-ai/claude-code/bin/claude.exe`。',
      detectedAt: now,
      candidates: tried,
    };
    cached = { override, detectedAt: now, result };
    return result;
  }

  const probed = probeVersion(resolved);
  const result = {
    found: true,
    path: resolved,
    version: probed.version,
    error: '',
    detectedAt: now,
    candidates: tried,
  };
  cached = { override, detectedAt: now, result };
  return result;
}

/**
 * 清空探测缓存（测试与「重新探测」按钮用）。
 * @returns {void}
 */
export function resetClaudeCache() {
  cached = null;
}
// @AI-End Cl5vN 20261113 DSH
