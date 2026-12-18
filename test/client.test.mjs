// @AI-Begin Ny7cV 20261118 Claude Code
/**
 * client.js 静态结构单测：不渲染 UI，只校验注册点、文案键与 AI 标记。
 *
 * 覆盖：AI 标记成对且 ID/日期合规、右侧栏类型与正文注册、自动打开挂载点、
 * 紧凑布局类名、返回的 inject 服务、zh/en 键集一致、代码里引用的 key 都在字典内。
 *
 * 运行：node test/client.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(path.join(HERE, '..', 'client.js'), 'utf8');
const LINES = SOURCE.split(/\r?\n/);

/** @type {{ name: string, fn: () => void }[]} */
const tests = [];
/** 注册一个用例。 */
function test(name, fn) {
  tests.push({ name, fn });
}

test('AI 标记成对且 ID/日期合规', () => {
  const stack = [];
  const seen = new Set();
  const beginPattern = /@AI-Begin\s+(\S+)\s+(\d{8})\b/;
  const endPattern = /@AI-End\s+(\S+)\s+(\d{8})\b/;
  LINES.forEach((line, index) => {
    const begin = beginPattern.exec(line);
    const end = endPattern.exec(line);
    if (begin !== null) {
      assert.match(begin[1], /^[A-Za-z0-9]{5}$/, '第 ' + (index + 1) + ' 行 ID 不是 5 位字母数字');
      assert.match(begin[2], /^\d{8}$/, '第 ' + (index + 1) + ' 行日期不是 yyyyMMdd');
      assert.equal(seen.has(begin[1]), false, 'ID 重复：' + begin[1]);
      seen.add(begin[1]);
      stack.push({ id: begin[1], date: begin[2], line: index + 1 });
    } else if (end !== null) {
      const top = stack.pop();
      assert.ok(top, '第 ' + (index + 1) + ' 行出现无配对的 @AI-End');
      assert.equal(end[1], top.id, '第 ' + (index + 1) + ' 行 ID 与 Begin 不一致');
      assert.equal(end[2], top.date, '第 ' + (index + 1) + ' 行日期与 Begin 不一致');
    }
  });
  assert.equal(stack.length, 0, '存在未闭合的 @AI-Begin：' + stack.map((item) => item.id).join(', '));
});

test('注册右侧栏类型与正文', () => {
  assert.match(SOURCE, /ctx\.sidebarRightTabs\.register\(\{/);
  assert.match(SOURCE, /kind:\s*SIDEBAR_KIND/);
  assert.match(SOURCE, /id:\s*'dsh-claude-cli'/);
  assert.match(SOURCE, /key:\s*'dsh-claude-cli'/);
  assert.match(SOURCE, /name:\s*'sidebar\.right\.pane\.tab'/);
  assert.match(SOURCE, /\}, SidebarBody\)/);
});

test('自动打开挂载在会话头部并调用 openTabIn', () => {
  assert.match(SOURCE, /name:\s*'conversation\.session\.header\.actions'/);
  assert.match(SOURCE, /id:\s*'claude-cli-auto-open'/);
  assert.match(SOURCE, /\}, AutoOpen\)/);
  assert.match(SOURCE, /ctx\.sidebarRight\.openTabIn\(sessionId, SIDEBAR_KIND, \{\}\)/);
  assert.match(SOURCE, /ctx\.sidebarRight\.tabsIn\(sessionId\)/);
  assert.match(SOURCE, /AUTO_OPEN_FAST_MS = 1500/);
  assert.match(SOURCE, /AUTO_OPEN_SLOW_MS = 6000/);
  assert.match(SOURCE, /AUTO_OPEN_RETRY_MAX = 2/);
});

test('inject 声明 sidebarRight 服务', () => {
  const match = /return \{ inject: \[([^\]]+)\], apply \}/.exec(SOURCE);
  assert.ok(match, '未找到 return inject 声明');
  assert.match(match[1], /'sidebarRightTabs'/);
  assert.match(match[1], /'sidebarRight'/);
  assert.match(match[1], /'slots'/);
  assert.match(match[1], /'locale'/);
});

test('紧凑布局类名齐全', () => {
  // @AI-Begin Bh5yU 20261214 Claude Code
  const classes = ['cc-side', 'cc-sideStatus', 'cc-activity', 'cc-chips', 'cc-step', 'cc-result', 'cc-diag', 'cc-sideScroll', 'cc-permbar', 'cc-permbarHint',
    // @AI-Begin Wq4nB 20261214 Claude Code
    'cc-permbarSelect'
    // @AI-End Wq4nB 20261214 Claude Code
  ];
  // @AI-End Bh5yU 20261214 Claude Code
  for (const name of classes) {
    assert.ok(SOURCE.includes('.' + name) || SOURCE.includes("'" + name), '缺少类名 ' + name);
  }
});

test('zh/en 键集完全一致', () => {
  const zhBlock = /const zh = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  const enBlock = /const en = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  assert.ok(zhBlock, '未找到 zh 字典');
  assert.ok(enBlock, '未找到 en 字典');
  const keysOf = (block) => [...block[1].matchAll(/'([^']+)':/g)].map((item) => item[1]).sort();
  assert.deepEqual(keysOf(enBlock), keysOf(zhBlock));
});

test('代码里引用的文案键都在字典中', () => {
  const zhBlock = /const zh = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  const keys = new Set([...zhBlock[1].matchAll(/'([^']+)':/g)].map((item) => item[1]));
  const used = [...SOURCE.matchAll(/\bt\('([^']+)'/g)].map((item) => item[1]);
  const missing = [...new Set(used)].filter((key) => keys.has(key) !== true);
  assert.deepEqual(missing, []);
});

// @AI-Begin Kl3uX 20261118 Claude Code
// @AI-Begin Zv3bH 20261119 DSH
test('结果行终端化：不再叠时间戳与原始 subtype', () => {
  assert.match(SOURCE, /function ResultCard\(\{ event, error, variant \}\)/);
  const body = /function ResultCard\(\{ event, error, variant \}\)[\s\S]*?\n    \}/.exec(SOURCE);
  assert.ok(body, '未找到 ResultCard 函数体');
  // 终端行只保留「已完成/失败 + 轮次·花费·耗时」，时间戳与 subtype 属宿主细节，不上屏
  assert.doesNotMatch(body[0], /h\(EventTime, \{ at: event\.at \}\)/);
  assert.doesNotMatch(body[0], /event\.subtype/);
  assert.match(body[0], /h\(TermRow, \{ glyph: '⏺'/);
  assert.match(SOURCE, /variant: 'page'/);
  assert.match(SOURCE, /cc-result--page/);
});
// @AI-End Zv3bH 20261119 DSH

// @AI-Begin Zw4cK 20261119 DSH
test('工具行不叠绝对时间戳', () => {
  const body = /function ToolStep\(\{ event, result, variant \}\)[\s\S]*?\n    \}/.exec(SOURCE);
  assert.ok(body, '未找到 ToolStep 函数体');
  assert.doesNotMatch(body[0], /h\(EventTime/);
  assert.match(body[0], /className: 'cc-termMeta'/);
});
// @AI-End Zw4cK 20261119 DSH

// @AI-Begin Tt4yQ 20261119 Claude Code
test('面板已打开时仍探测待授权请求并自动拉起面板', () => {
  // 不再因 hasTab() 早返回：面板打开时也要拉 /state，才能发现新的权限请求
  assert.doesNotMatch(SOURCE, /if \(hasTab\(\) === true\) \{[\s\S]{0,200}?AUTO_OPEN_SLOW_MS[\s\S]{0,60}?return;/);
  assert.match(SOURCE, /query\.set\('limit', '8'\)/);
  assert.match(SOURCE, /findPendingPermission\(jobs\)/);
  assert.match(SOURCE, /'perm:' \+ /);
  assert.match(SOURCE, /pendingEntry !== null \|\| Date\.now\(\) - lastActiveAt/);
  assert.match(SOURCE, /AUTO_OPEN_FAST_MS/);
});

test('权限决定走 POST /permission', () => {
  assert.match(SOURCE, /requestJson\(ROUTES \+ '\/permission', \{/);
  assert.match(SOURCE, /method: 'POST'/);
  assert.match(SOURCE, /body: \{ jobId: targetJob, requestId, decision \}/);
  assert.match(SOURCE, /resolvedPermissionIds/);
});

test('权限事件按 phase 渲染', () => {
  assert.match(SOURCE, /event\.phase === 'decision'/);
  assert.match(SOURCE, /event\.phase === 'request'/);
  assert.match(SOURCE, /event\.decision === 'allow'/);
  assert.ok(!SOURCE.includes("!== 'allowed'"), '不得再用 allowed 判定');
});

test('待授权卡片、倒计时与两个视图挂载齐全', () => {
  assert.match(SOURCE, /function PendingPermissionCard\(/);
  assert.match(SOURCE, /function useCountdown\(/);
  assert.match(SOURCE, /function findPendingPermission\(/);
  // @AI-Begin Zx7mM 20261119 DSH
  // 侧栏停靠、整页居中两种形态
  assert.match(SOURCE, /cc-permCard cc-permCard--dock/);
  assert.match(SOURCE, /cc-permDock/);
  assert.match(SOURCE, /dock: true,/);
  // @AI-End Zx7mM 20261119 DSH
  assert.match(SOURCE, /'perm\.allow'/);
  assert.match(SOURCE, /\.cc-permBtn--allow\{/);
  const mounted = SOURCE.split('h(PendingPermissionCard, {').length - 1;
  assert.equal(mounted, 2, '侧栏与整页各挂载一次');
  assert.match(SOURCE, /onPermission: permissionActions\.decide/);
});
// @AI-End Tt4yQ 20261119 Claude Code
// @AI-End Kl3uX 20261118 Claude Code

// @AI-Begin Tn8vK 20261118 Claude Code
test('紧凑工具步骤改为 pre-wrap 换行', () => {
  assert.doesNotMatch(SOURCE, /\.cc-stepPre\{[^}]*white-space:pre\}/);
  assert.match(SOURCE, /\.cc-stepPre\{[^}]*white-space:pre-wrap[^}]*\}/);
});

// @AI-Begin Kq4tR 20261119 DSH
test('事件流改为终端 transcript 行', () => {
  assert.match(SOURCE, /function TermRow\(\{ glyph, tone, children \}\)/);
  assert.match(SOURCE, /\.cc-termRow\{/);
  assert.match(SOURCE, /\.cc-termSub--in\{margin-left:0\}/);
  for (const glyph of ['⏺', '⎿', '✻', '$']) {
    assert.ok(SOURCE.includes("'" + glyph + "'"), '缺少终端字形 ' + glyph);
  }
  // 每个渲染器都要走 TermRow，且工具行不再使用卡片外框
  for (const name of ['TextEvent', 'ToolStep', 'ResultCard', 'CompactThinking', 'CompactInit']) {
    const body = new RegExp('function ' + name + '\\(([\\s\\S]*?)\\n    // @AI-End').exec(SOURCE);
    assert.ok(body, '未找到 ' + name);
    assert.ok(body[1].includes('h(TermRow'), name + ' 未使用 TermRow');
  }
  const toolStep = /function ToolStep\(([\s\S]*?)\n    \/\/ @AI-End/.exec(SOURCE)[1];
  assert.ok(toolStep.includes('cc-termHead'), '工具行缺少终端标题');
  assert.ok(!toolStep.includes('cc-cardHead'), '工具行不应再用卡片头');
  assert.ok(toolStep.includes('cc-termOut'), '工具行缺少缩进输出');
  // 整页的 init / 思考 / 孤立结果也复用终端行，不再各留一套卡片实现
  const initBody = /function InitEvent\(([\s\S]*?)\n    \/\/ @AI-End/.exec(SOURCE)[1];
  assert.ok(initBody.includes('h(CompactInit, { event })'), '整页 init 未复用终端行');
  const thinkingBody = /function ThinkingEvent\(([\s\S]*?)\n    \/\/ @AI-End/.exec(SOURCE)[1];
  assert.ok(thinkingBody.includes('h(CompactThinking, { event })'), '整页思考未复用终端行');
  const orphanBody = /function ToolResultEvent\(([\s\S]*?)\n    \/\/ @AI-End/.exec(SOURCE)[1];
  assert.ok(orphanBody.includes("h(TermRow, { glyph: '⎿'"), '孤立 tool_result 未改为终端行');
});
// @AI-End Kq4tR 20261119 DSH

test('宿主缺少侧栏服务时条件注册', () => {
  assert.match(SOURCE, /typeof ctx\.sidebarRightTabs\.register === 'function'/);
  assert.match(SOURCE, /typeof ctx\.sidebarRight\.openTabIn === 'function'/);
  assert.match(SOURCE, /typeof ctx\.sidebarRight\.tabsIn === 'function'/);
  assert.match(SOURCE, /if \(canUseSidebarTabs === true\) \{/);
  assert.match(SOURCE, /if \(canUseSidebarTabs === true && canUseSidebarRight === true\) \{/);
});
// @AI-End Tn8vK 20261118 Claude Code

// @AI-Begin Ct8vL 20261118 Claude Code
test('版本提示文案键与 /version 请求路径齐全', () => {
  const zhBlock = /const zh = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  const enBlock = /const en = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  assert.ok(zhBlock, '未找到 zh 字典');
  assert.ok(enBlock, '未找到 en 字典');
  const count = (text, needle) => text.split(needle).length - 1;
  for (const key of ['version.title', 'version.ignore']) {
    assert.equal(count(zhBlock[1], "'" + key + "':"), 1, 'zh 字典中 ' + key + ' 应出现一次');
    assert.equal(count(enBlock[1], "'" + key + "':"), 1, 'en 字典中 ' + key + ' 应出现一次');
  }
  assert.ok(SOURCE.includes("ROUTES + '/version'"), '缺少 /version 请求路径');
  assert.ok(SOURCE.includes('function useVersionNotice('), '缺少版本检查 hook');
  assert.ok(SOURCE.includes('function VersionModal('), '缺少版本提示弹窗');
});
// @AI-End Ct8vL 20261118 Claude Code

// @AI-Begin Hs6Uv 20261203 Claude Code
test('设置页注册 settings.section，表单读写 /config 并复用 cc-* 令牌', () => {
  assert.match(SOURCE, /ctx\.slots\.inject\('settings\.section'/);
  assert.match(SOURCE, /name:\s*'settings\.section'/);
  assert.match(SOURCE, /id:\s*'claude-cli'/);
  assert.match(SOURCE, /order:\s*20/);
  assert.match(SOURCE, /label:\s*\(\)\s*=>\s*t\('settings\.nav'\)/);
  assert.match(SOURCE, /\}, ClaudeCliSettingsPage\)/);
  assert.match(SOURCE, /function ClaudeCliSettingsPage\(/);
  assert.match(SOURCE, /function renderSettingsField\(/);
  // GET 与 POST 都打 ROUTES + '/config'
  const configRequests = SOURCE.split("ROUTES + '/config'").length - 1;
  assert.ok(configRequests >= 2, 'GET / POST 都应请求 /config');
  assert.match(SOURCE, /body: \{ config: draft \}/);
  // 开关必须是可达的 role="switch" 按钮
  assert.match(SOURCE, /role: 'switch'/);
  assert.match(SOURCE, /'aria-checked': checked/);
  assert.match(SOURCE, /'aria-label': labelText/);
  // 保存/状态/重载文案键齐全
  for (const key of ['settings.action.save', 'settings.action.reset', 'settings.action.reload',
    'settings.state.saved', 'settings.state.saving', 'settings.state.failed',
    'settings.state.noSave', 'settings.state.reloadHint']) {
    assert.ok(SOURCE.includes("'" + key + "'"), '缺少文案键 ' + key);
  }
  assert.match(SOURCE, /cc-cfgNote/);
  // @AI-Begin Mv4Ts 20261217 Claude Code
  // 设置页需可纵向滚动且操作栏吸底，避免保存按钮被 overflow:hidden 裁掉
  assert.match(SOURCE, /\.cc-cfg\{[^}]*overflow-y:auto/);
  assert.match(SOURCE, /\.cc-cfgActions\{[^}]*position:sticky[^}]*bottom:0/);
  // @AI-End Mv4Ts 20261217 Claude Code
  // 根节点颜色只能来自 .cc-root/.cc-cfg 的变量块，表单类名统一 cc-cfg 前缀
  assert.match(SOURCE, /\.cc-root,\.cc-cfg\{/);
  for (const name of ['cc-cfg', 'cc-cfgGroup', 'cc-cfgRow', 'cc-cfgInput', 'cc-cfgSelect',
    'cc-cfgSwitch', 'cc-cfgActions', 'cc-cfgStatus', 'cc-cfgNote', 'cc-cfgNotice']) {
    assert.ok(SOURCE.includes('.' + name) || SOURCE.includes("'" + name), '缺少类名 ' + name);
  }
});

test('设置页文案键按任务书清单在 zh/en 中各出现一次', () => {
  const zhBlock = /const zh = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  const enBlock = /const en = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  assert.ok(zhBlock, '未找到 zh 字典');
  assert.ok(enBlock, '未找到 en 字典');
  const required = [
    'settings.nav', 'settings.title', 'settings.intro',
    'settings.group.basic', 'settings.group.basicHint',
    'settings.group.tools', 'settings.group.toolsHint',
    'settings.group.budget', 'settings.group.budgetHint',
    'settings.group.runtime', 'settings.group.runtimeHint',
    'settings.field.claudePath', 'settings.field.claudePathHint',
    'settings.field.model', 'settings.field.modelHint',
    'settings.field.effort', 'settings.field.effortHint',
    'settings.field.permissionMode', 'settings.field.permissionModeHint',
    'settings.field.permissionPrompts', 'settings.field.permissionPromptsHint',
    'settings.field.permissionRelay', 'settings.field.permissionRelayHint',
    'settings.field.allowedTools', 'settings.field.allowedToolsHint',
    'settings.field.disallowedTools', 'settings.field.disallowedToolsHint',
    'settings.field.appendSystemPrompt', 'settings.field.appendSystemPromptHint',
    'settings.field.maxBudgetUsd', 'settings.field.maxBudgetUsdHint',
    'settings.field.timeoutMs', 'settings.field.timeoutMsHint',
    'settings.field.warnTimeoutMs', 'settings.field.warnTimeoutMsHint',
    'settings.field.warnIntervalMs', 'settings.field.warnIntervalMsHint',
    'settings.field.includePartialMessages', 'settings.field.includePartialMessagesHint',
    'settings.field.maxJobs', 'settings.field.maxJobsHint',
    'settings.field.eventLimit', 'settings.field.eventLimitHint',
    'settings.field.pollMs', 'settings.field.pollMsHint',
    'settings.action.save', 'settings.action.reset', 'settings.action.reload',
    'settings.state.loading', 'settings.state.saved', 'settings.state.saving',
    'settings.state.failed', 'settings.state.noSave', 'settings.state.reloadHint',
    'settings.option.default', 'settings.option.unlimited',
  ];
  for (const key of required) {
    const needle = "'" + key + "':";
    assert.equal(zhBlock[1].split(needle).length - 1, 1, 'zh 缺少或重复文案键 ' + key);
    assert.equal(enBlock[1].split(needle).length - 1, 1, 'en 缺少或重复文案键 ' + key);
  }
});
// @AI-End Hs6Uv 20261203 Claude Code

// @AI-Begin Ci8nV 20261214 Claude Code
test('右侧栏权限模式选择器：ModeBar 结构与切换路由齐全', () => {
  assert.match(SOURCE, /function ModeBar\(/);
  assert.ok(SOURCE.includes("ROUTES + '/permission-mode'"), '缺少会话级权限模式切换路由');
  assert.match(SOURCE, /cc-permbarSelect/);
  // @AI-Begin Xr9cD 20261214 Claude Code
  assert.match(SOURCE, /\.cc-permbar \.cc-permbarSelect/, '权限模式选择器须用后代选择器，避免被 .cc-cfgSelect 基础规则覆盖');
  // @AI-End Xr9cD 20261214 Claude Code
  assert.match(SOURCE, /cc-permbarHint/);
  assert.ok(SOURCE.includes("'permbar.hint.'"), '缺少动态提示键前缀');
  assert.match(SOURCE, /'aria-live'/);
});
// @AI-End Ci8nV 20261214 Claude Code

// @AI-Begin Dj7mW 20261214 Claude Code
test('权限模式选择器文案键在 zh/en 中各出现一次', () => {
  const zhBlock = /const zh = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  const enBlock = /const en = \{([\s\S]*?)\n    \};/.exec(SOURCE);
  assert.ok(zhBlock, '未找到 zh 字典');
  assert.ok(enBlock, '未找到 en 字典');
  const keys = [
    'permbar.label',
    'permbar.scope',
    'permbar.failed',
    'permbar.hint.acceptEdits',
    'permbar.hint.auto',
    'permbar.hint.bypassPermissions',
    'permbar.hint.manual',
    'permbar.hint.dontAsk',
    'permbar.hint.plan',
  ];
  for (const key of keys) {
    const needle = "'" + key + "':";
    assert.equal(zhBlock[1].split(needle).length - 1, 1, 'zh 字典中 ' + key + ' 应出现一次');
    assert.equal(enBlock[1].split(needle).length - 1, 1, 'en 字典中 ' + key + ' 应出现一次');
  }
});
// @AI-End Dj7mW 20261214 Claude Code

for (const { name, fn } of tests) {
  fn();
  console.log('  ok   ' + name);
}
console.log('\nclient.test.mjs 全部通过（' + tests.length + ' 个用例）');
// @AI-End Ny7cV 20261118 Claude Code
