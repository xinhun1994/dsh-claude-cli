# dsh-claude-cli · 实现契约（v1）

> 本文件是 Host 半与 Client 半之间的唯一事实来源。两端各自实现，不得改动本契约中已固定的
> 名字、字段、语义；确需变更先改本文件。

---

## 1. 身份

| 项 | 值 |
| --- | --- |
| 包名 | `dsh-claude-cli` |
| 工作区目录 | `D:\ai-product\dsh-plugins\dsh-claude-cli` |
| profile patch id | `claude-cli` |
| Host 工具名 | `claude_cli` |
| 会话页视图 id | `claude-cli`（`conversation.view`，order 100） |
| 路由前缀 | `/api/dsh-claude-cli` |
| 语言命名空间 | `dsh-claude-cli` |
| 样式表 id | `dsh-claude-cli-style` |
| 事件流视图标签 | `Claude Code` |

模块约定：纯 ESM、零第三方依赖、JavaScript（无 TS/无构建）、`import` 相对路径必须带 `.js`。
Host 在 Node 侧运行（可用 `node:*`），Client 在浏览器侧运行（只能 `require('react')`）。

## 2. Host 工具 `claude_cli`

```js
{
  name: 'claude_cli',
  description: '把一段开发任务委派给本机 Claude Code CLI（claude -p）执行，并把最终结果取回主任务；'
    + '执行过程中的思考、工具调用、命令输出可在会话页「Claude Code」视图实时查看。'
    + '长任务用 run_in_background=true，再用 job_output 取回。',
  parameters: { /* 见下表 */ },
  output: { schema: TEXT_OUTPUT_SCHEMA, render: renderText },
  isConcurrencySafe: () => false,
  async execute(args, exec) { /* ... */ }
}
```

入参（`additionalProperties: false`）：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `task` | string | 是 | 任务书全文（越具体越好，可含验收标准） |
| `cwd` | string | 否 | 工作目录绝对路径；缺省用当前会话 cwd |
| `model` | string | 否 | 覆盖默认模型 |
| `effort` | enum `low\|medium\|high\|xhigh\|max` | 否 | 覆盖默认 effort |
| `permissionMode` | enum `acceptEdits\|auto\|bypassPermissions\|manual\|dontAsk\|plan` | 否 | 覆盖默认权限模式 |
<!-- @AI-Begin Ct9Yw 20261116 Claude Code -->
| `permissionRelay` | boolean | 否 | 开启权限中继：需要审批时暂停并等主任务用 `claude_cli_permission` 审批（默认 false） |
<!-- @AI-End Ct9Yw 20261116 Claude Code -->
| `allowedTools` | string[] | 否 | 追加放行的工具名 |
| `appendSystemPrompt` | string | 否 | 追加系统提示 |
| `resume` | string | 否 | 续接 Claude 会话：session id 或 `latest`（`latest` → `--continue`） |
| `maxBudgetUsd` | number | 否 | 本次花费上限（美元） |
| `run_in_background` | boolean | 否 | 默认 false；true 时空闲返回 job id |
<!-- @AI-Begin Jp3Lc 20261203 Claude Code -->
| `timeoutMs` | integer | 否 | 覆盖默认硬超时毫秒数；`0` = 不限制（插件默认 0，即不限制） |
<!-- @AI-End Jp3Lc 20261203 Claude Code -->

<!-- @AI-Begin Fd2Qs 20261116 Claude Code -->
`permissionMode` 缺省为 `bypassPermissions`：headless 模式没有审批面，且 `permissionPrompts` 默认为 `none`，
`acceptEdits` 等需要审批的模式下，Bash / PowerShell / cwd 之外的路径 / 部分 MCP 工具会被**自动拒绝**；
需要更保守时按次传 `acceptEdits`，并把要用的工具名加进 `allowedTools` 白名单。
<!-- @AI-End Fd2Qs 20261116 Claude Code -->

返回文本（`return { text }`）——**固定结构**，主任务据此判断成败：

```
<最终结果正文（result.text）；没有正文时写「（Claude Code 没有返回文本结果）」>

---
session: <claude session uuid 或 未捕获>
job: <job_xxx>  （会话页「Claude Code」视图可看完整事件流）
model: <model> · permission: <mode> · turns: <n> · cost: $<0.0000> · duration: <12.3s>
tools: Bash×2, Edit×1        ← 没有工具调用时整行省略
cwd: <绝对路径>
status: completed
```

失败时在正文位置写 `Claude Code 执行失败：<错误信息>`，并保留同样的 `---` 页脚（`status` 为
`failed` / `killed` / `timeout`）。

<!-- @AI-Begin Lr2Ne 20261203 Claude Code -->
`status` 为 `timeout` / `killed` 时正文改为两段：第一段是失败原因，第二段是「已产生的输出」
（任务运行期间已累积的助手文本，可能不完整；没有时写「（没有已产生的输出）」）。`failed` 分支
保持只写失败原因。
<!-- @AI-End Lr2Ne 20261203 Claude Code -->

后台模式返回：

```
已在后台启动 Claude Code 任务：job_xxx
label: <前 60 字任务摘要>
会话页「Claude Code」视图可以看到实时事件流；用 job_output job_id="job_xxx" 取回结果。
```

### 2.1 返回值与渲染约定（踩过的坑）

- `execute` 返回 `{ text }`（`TEXT_OUTPUT_SCHEMA`），`output.render` 的签名是 **`(args, value)`**，不是 `(value)`：
  ```js
  function renderText(_args, value) { return [{ type: 'text', text: String(value?.text ?? '') }]; }
  ```
  写成单参数会让 harness 把 `args` 当返回值 → 主任务只看到空输出（本插件 v0.1.0 曾因此把结果丢给会话层，修复标记 `R7fK2`）。
- 页脚固定六到七行（见上文），`job:` 行必须带 `job_xxx`，面板与 `job_output` 都靠它对应同一个任务。

## 3. 任务记录 JobSummary

`GET /state` 的 `jobs[]` 元素，也是面板列表行：

```json
{
  "id": "job_1a2b3c4d",
  "sessionId": "sess_abc",
  "label": "给登录页加一个记住我勾选框",
  "task": "任务原文前 400 字",
  "cwd": "D:\\ai-product\\demo",
  "model": "claude-opus-5",
  "permissionMode": "bypassPermissions",
  "status": "running",
  "claudeSessionId": "cfc85c50-3b72-4ee9-bf00-585df6b1653c",
  "startedAt": 1763000000000,
  "finishedAt": 0,
  "exitCode": null,
  "costUsd": 0.1271,
  "numTurns": 3,
  "durationMs": 12345,
  "error": "",
  "eventCount": 42,
  "lastSeq": 42,
  "hasResult": false,
  <!-- @AI-Begin Ct1Za 20261116 Claude Code -->
  "pendingPermission": null
  <!-- @AI-End Ct1Za 20261116 Claude Code -->
}
```

- `status`：`starting` | `running` | `completed` | `failed` | `killed` | `timeout`。前两者为「进行中」。
- `sessionId`：发起这次委派的 DSH 会话 id（job owner）。面板只列与当前会话一致的任务；空串表示任务没有会话归属，不下发给面板。
- `bug` 等其它字段不要加；需要新增先改本契约。
- `exitCode` 未结束时为 `null`。
- `costUsd`/`numTurns`/`durationMs` 未知时分别为 `0`/`0`/`0`。
<!-- @AI-Begin Ct4Zd 20261116 Claude Code -->
- `pendingPermission`：`null`，或最早的待审批请求 `{ requestId, toolName, reason, at }`；只在权限中继任务暂停时非空。
<!-- @AI-End Ct4Zd 20261116 Claude Code -->

## 4. 事件模型

每个事件都是 `{ seq, at, type, ...payload }`，`seq` 从 1 开始单调递增（**每个任务独立计数**），
`at` 为毫秒时间戳。共 11 种 `type`：

| type | payload | 来源 |
| --- | --- | --- |
| `status` | `{status:'starting'\|'running'\|'closing'\|'done', detail?:string}` | 进程生命周期 |
| `init` | `{sessionId, cwd, model, permissionMode, toolCount, tools:string[], mcpServers:[{name,status}]}` | CLI `system/init` |
| `thinking` | `{text}` | assistant `thinking` 块（截断 4000） |
| `text` | `{text}` | assistant `text` 块 / `--include-partial-messages` 增量（截断 8000） |
| `tool_use` | `{toolId, name, input:object, summary:string}` | assistant `tool_use` 块 |
| `tool_result` | `{toolId, name, isError:boolean, text, chars:number}` | user `tool_result` 块（text 截断 4000） |
| `notice` | `{level:'info'\|'warn'\|'error', text, key?}` | `system/notification` 等 |
| `permission` | `{toolName, toolId?, decision:'denied'\|'allowed', detail}` | `system/permission_denied` |
| `result` | `{subtype, isError:boolean, text, claudeSessionId, durationMs, durationApiMs, costUsd, numTurns}` | CLI `result` |
| `error` | `{message}` | 进程/解析/超时错误 |
| `log` | `{stream:'stderr', text}` | 子进程 stderr（截断 4000） |

规则：

- `tool_use.summary` 是给列表用的一行摘要：优先 `input.description` > `input.command` >
  `input.file_path` > `input.pattern` > JSON 前 80 字，`oneLine` 后截断 120。
- `tool_result.name` 由 `tool_use` 的 `toolId` 反查得到，查不到写 `''`。
- 未知的 CLI 事件类型**不要**变成事件（静默丢弃），但解析失败的行必须以 `log`（stream `stderr`）
  或 `notice`（level `warn`）暴露，禁止静默吞掉。
- 环形缓冲上限来自配置 `eventLimit`（默认 5000），超出丢最旧的；`seq` 不回退。

## 5. 路由契约

全部只监听本机回环；HTTP 方法不符返回 405，非法 JSON 返回 400，内部错误返回 500，错误体统一
`{ ok:false, error:"<中文原因>" }`。响应头 `content-type: application/json; charset=utf-8` 且
`cache-control: no-store`。

### 5.1 `GET /api/dsh-claude-cli/health`

```json
{
  "ok": true,
  "now": 1763000000000,
  "plugin": { "name": "dsh-claude-cli", "version": "0.1.0" },
  "claude": { "found": true, "path": "C:\\...\\bin\\claude.exe", "version": "2.1.323", "error": "", "detectedAt": 1763000000000 },
  "config": {
    "model": "", "effort": "", "permissionMode": "bypassPermissions", "permissionPrompts": "none",
    <!-- @AI-Begin Ct5Ze 20261116 Claude Code -->
    "permissionRelay": false,
    <!-- @AI-End Ct5Ze 20261116 Claude Code -->
<!-- @AI-Begin Kq7Md 20261203 Claude Code -->
    "timeoutMs": 0, "warnTimeoutMs": 300000, "warnIntervalMs": 120000,
<!-- @AI-End Kq7Md 20261203 Claude Code -->
    "includePartialMessages": false, "pollMs": 900
  },
  "jobs": { "total": 3, "running": 1 }
}
```

`claude.found=false` 时 `error` 必填中文说明（例如「未找到 claude 可执行文件」）。

### 5.2 `GET /api/dsh-claude-cli/state`

查询参数：`sessionId`（可选，DSH 会话 id，用于只取本会话发起的任务）、`jobId`（可选，选中任务）、
`after`（整数，默认 0，只返回 `seq > after` 的事件）、`limit`（整数，默认 400，上限 1000）。

```json
{
  "ok": true,
  "now": 1763000000000,
  "sessionId": "sess_abc",
  "selectedJobId": "job_1a2b3c4d",
  <!-- @AI-Begin Ct2Zb 20261116 Claude Code -->
  "pendingPermission": null,
  <!-- @AI-End Ct2Zb 20261116 Claude Code -->
  <!-- @AI-Begin Hm6uS 20261214 Claude Code -->
  "permissionMode": "auto",
  <!-- @AI-End Hm6uS 20261214 Claude Code -->
  "jobs": [ /* JobSummary[]，默认按 startedAt 倒序，最多 50 条 */ ],
  "events": [ /* 选中任务的事件，seq 升序，最多 limit 条 */ ],
  "next": 42,
  "truncated": false
}
```

- 未传 `jobId` 时选中「该会话最近启动的任务」，只在同一 `sessionId` 内挑选；`sessionId` 为空或没有任务时 `selectedJobId` 为 `null`、`events` 为空、`next` 为 0。
- **`jobs[]` 只包含 `sessionId` 指定会话发起的任务**：未传 `sessionId`、或该会话没有任务时为空数组（绝不跨会话泄漏）。`selectedJobId` 也只在同一会话内挑选，除非显式传 `jobId` 指定。
- **`jobId` 同样受会话约束**：显式传的 `jobId` 若不属于 `sessionId` 指定的会话，视为未选中（`selectedJobId: null`、`events: []`），不返回它的事件。会话 id 允许 `session-` 前缀差异与被截断的前缀（≥8 位），由 `lib/text.js` 的 `sameSessionId()` 统一判定。
- `truncated=true` 表示调用方给的 `after` 早于环形缓冲下界（事件已被丢弃），面板应整体重置。
- `next` 恒等于本次返回的最后一个事件的 `seq`；没有事件时原样回传 `after`。
<!-- @AI-Begin Jp5wX 20261214 Claude Code -->
- **`permissionMode`**：该 `sessionId` 的会话级权限模式（string，默认取插件配置 `permissionMode`，缺省 `bypassPermissions`）。取值与六档固定顺序一致：`acceptEdits` / `auto` / `bypassPermissions` / `manual` / `dontAsk` / `plan`。只有 `acceptEdits` / `auto` / `manual` 走审批面（`--permission-prompts host` + `--permission-prompt-tool mcp__dsh_perm__approve` + `--mcp-config`），其余三档为 `--permission-prompts none` 且不开中继；切换见 §5.9。
<!-- @AI-End Jp5wX 20261214 Claude Code -->

### 5.3 `POST /api/dsh-claude-cli/cancel`

请求体 `{ "jobId": "job_xxx" }` → `{ "ok": true, "cancelled": true, "status": "killed" }`；
任务不存在返回 404；已结束返回 `{ ok:true, cancelled:false, status:"completed" }`。

### 5.4 `POST /api/dsh-claude-cli/detect`

重新探测 claude 可执行文件，返回与 `/health` 相同的 `claude` 对象（面板「重新探测」按钮用）。

<!-- @AI-Begin Cn5rW 20261118 Claude Code -->
### 5.5 `GET /api/dsh-claude-cli/version`

比较本机 Claude Code CLI 版本与 npm registry 最新版
（`https://registry.npmjs.org/@anthropic-ai/claude-code/latest`）。query 支持 `force=1`：
跳过 6 小时内存缓存重新查询。

```json
{
  "ok": true,
  "now": 1763000000000,
  "current": "2.1.323",
  "latest": "2.1.327",
  "hasUpdate": true,
  "checkedAt": 1763000000000,
  "installCommand": "npm i -g @anthropic-ai/claude-code@latest"
}
```

<!-- @AI-Begin Ln6sQ 20261118 Claude Code -->
- `current` 取自 `/health` 同一套 claude 探测结果（`state.detect()`，`claudePath` 配置生效并共用同一份探测缓存），不再单独探测；`force=1` 时探测与 registry 查询都强制刷新。
<!-- @AI-End Ln6sQ 20261118 Claude Code -->
- `current` 为空（未探测到 CLI）时 `hasUpdate` 恒为 `false`，不提示未知版本。
- registry 查询失败（网络 / 超时 / 非 2xx / JSON 异常）**不返回错误状态**：仍为 `200` 且 `ok:true`，
  额外带中文 `error`，此时 `latest` 为空串、`hasUpdate:false`。
- `checkedAt` 为 registry 查询成功的时间（毫秒）；失败时为本次尝试时间。
<!-- @AI-End Cn5rW 20261118 Claude Code -->

### 5.6 `POST /api/dsh-claude-cli/permission`

面板上的「允许 / 拒绝」按钮走这条路（与 `claude_cli_permission` 工具共用
`registry.resolvePermission`）。请求体：

```json
{ "jobId": "job_1a2b3c4d", "requestId": "r1a2b3c4d", "decision": "allow", "message": "" }
```

- `jobId`、`decision`（`allow` / `deny`）必填，缺任一或取值非法 → `400 { ok:false, error }`；
- `requestId` 可省略，省略时取该任务最早的待审批请求；
- 成功 → `200 { "ok": true, "requestId": "r1a2b3c4d", "decision": "allow" }`；
- 任务不存在、没有待审批请求、请求 id 对不上 → `404`（`job_not_found` / `no_pending` / `not_found`）；
- 请求已过期或已决定 → `409`（`expired` / `already_decided`），面板据此结束倒计时并刷新；
- 非回环来源 → `403`。

<!-- @AI-Begin Is8Vw 20261203 Claude Code -->
### 5.7 `/api/dsh-claude-cli/config`（单条 exact 路由，按方法分发 GET/POST）

设置页读取当前插件配置：

```json
{
  "ok": true,
  "canSave": true,
  "config": { "claudePath": "", "model": "", "permissionMode": "bypassPermissions", "pollMs": 900 },
  "defaults": { "maxJobs": 30, "eventLimit": 5000 }
}
```

- `config` 是当前生效的完整归一化配置，键顺序固定为
  `claudePath, model, effort, permissionMode, permissionPrompts, permissionRelay, allowedTools,
  disallowedTools, appendSystemPrompt, maxBudgetUsd, timeoutMs, warnTimeoutMs, warnIntervalMs,
  includePartialMessages, maxJobs, eventLimit, pollMs`；
- `defaults` 是 `lib/jobs.js` `DEFAULT_CONFIG` 的深拷贝，供「恢复默认」使用；
- `canSave=true` 表示读取/保存时宿主提供 `configEditor` 且 `ctx.fiber.entry` 是对象（每次读取或保存时实时判断，不缓存创建时状态；`configEditor` 晚于插件激活也能保存）；
- `buildRoutes` 未拿到 `configManager` 时（老测试 / 降级）仍返回 `200`，`canSave:false`，
  `config` 取路由的当前配置，`defaults` 取默认配置。

### 5.8 `POST /api/dsh-claude-cli/config`（与 §5.7 同一条 exact 路由，POST 分支）

请求体 `{ "config": { ... } }`（部分键即可）。成功 → `200 { ok:true, config }`，
`config` 为合并后的完整配置，之后启动的新任务使用新配置。

- 校验失败 → `400 { ok:false, error:"<中文原因>" }`：类型 / 枚举 / 范围非法、未知键
  （`不支持的配置项：a、b`）、body.config 不是对象（`配置补丁必须是 JSON 对象`）；
- 宿主没有 `configEditor` → `409`，`error` 为
  `当前 profile 不支持保存插件配置（缺少 configEditor），请手工编辑 cordis.patch.yml`；
- `configEditor.edit` 抛错 → `500`，`error` 原样透出中文原因；
- 非回环来源 → `403`，方法不符 → `405`，请求体超过 64KB → `400`。

保存走 `ctx.get('configEditor').edit(ctx.fiber.entry, () => next)`：回调返回
「当前完整配置 + 本次补丁」，由 Host 负责写回 profile 的 `cordis.patch.yml`。
<!-- @AI-End Is8Vw 20261203 Claude Code -->

<!-- @AI-Begin In3vY 20261214 Claude Code -->
### 5.9 `POST /api/dsh-claude-cli/permission-mode`

切换某个 DSH 会话的权限模式（右侧栏「Claude Code」面板底部选择器）。请求体：

```json
{ "sessionId": "sess_abc", "permissionMode": "plan" }
```

- `sessionId` 必填（trim 后非空），`permissionMode` 必须是六个合法值之一（`acceptEdits` / `auto` / `bypassPermissions` / `manual` / `dontAsk` / `plan`）；缺任一或取值非法 → `400 { ok:false, error }`；
- 成功 → `200 { "ok": true, "sessionId": "sess_abc", "permissionMode": "plan" }`；
- 宿主 registry 不支持 `setSessionPermissionMode` → `409 { ok:false, error }`；
- 方法不符 → `405`（只接受 POST），非回环来源 → `403`；
- 模式只存在内存中，只影响该会话**之后新启动**的任务，不写配置文件，重启 DSH 后回退为插件配置 `permissionMode`（缺省 `bypassPermissions`）。
<!-- @AI-End In3vY 20261214 Claude Code -->

## 6. Client 面板要求

注册：

```js
ctx.slots.inject('conversation.view', () => ctx.slots.register({
  name: 'conversation.view',
  id: 'claude-cli',
  order: 100,
  locale: NS,
  label: () => t('view.label'),
}, ClaudeCliView));
```

- 组件签名 `function ClaudeCliView({ sessionId })`；`sessionId` 可能为 undefined（则不带
  `sessionId` 查询，展示全部任务）。
- 数据全部来自 `/api/dsh-claude-cli/*`，**不使用** `ctx.connection`。
- 轮询：有进行中任务时用 `config.pollMs`（来自 `/health`，缺省 900ms），否则 5000ms 空闲轮询；
  页面 `document.hidden` 时暂停轮询，恢复可见立刻拉一次。
- 切换任务（点列表行）时把 `after` 重置为 0 重新拉取。
- 卸载时清掉定时器与 `<style>`。

布局（两栏，桌面）：

```
┌ 头部 56px：Claude Code · 状态胶囊 · 右：重新探测 / 取消当前任务 ────────────────┐
├ 左栏 280px：任务列表（label / 状态 / 耗时·花费） ┬ 右栏：事件流（滚动区）─────────┤
└─────────────────────────────────────────────┴──────────────────────────────┘
```

事件流渲染（v0.4.0 起改为终端 transcript 行，`⏺` / `⎿` / `✻` / `$` 四种字形）：

- `status`：小字灰条（`starting/running/closing/done` 映射中文）。
- `init`：`$ claude -p <model> · <permissionMode>` 一行，展开看 cwd / 工具数 / MCP 服务错误数。
- `thinking`：`✻ 思考中 · N 字`，默认折叠，展开后正文最高 240px 内滚。
- `text`：`⏺` + 正文段落，`white-space: pre-wrap`，不叠时间戳。
- `tool_use`：`⏺ 工具名(summary)` + 右侧耗时；结果以缩进 `⎿` 行预览前 3 行 / 200 字，
  失败用 `--cc-danger`；展开显示 `input` JSON（`<pre>`，等宽、可换行）。
- `tool_result`：同 `toolId` 时并入上行；孤立结果进诊断折叠区。
- `permission`：请求阶段 `⏺ 需要授权：<toolName>` + 缩进入参摘要 + 行内「允许 / 拒绝」；
  决定阶段 `⏺ 已允许 / 已拒绝 / 已超时：<toolName>`；只有 `decision === 'allow'` 才算放行。
- `notice` / `log`：小字条，`level` 决定前缀。
- `result`：`⏺ 已完成 / 失败` + `turns / cost / duration`；正文超过 12 行折叠，附复制。
- `error`：错误行（中文）。

自动跟随：滚动区默认跟随最新事件；用户上滚超过 32px 则暂停跟随并显示「回到最新」按钮，点回底部恢复。

空态（无任务）：「还没有 Claude Code 任务」+ 一行说明「在对话里让 DSH 调用 `claude_cli` 即可，
这里会实时显示它的思考、工具调用与输出」。

错误态：路由不可达时显示「无法连接到插件后端」+ 具体原因 + 「重试」按钮，禁止空白页。

样式（继承 DSH 宿主主题，强约束）：

- 颜色**不得硬编码**，一律消费宿主 token：`--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、
  `--dsw-alias-interactive-bg-hover`、`--dsw-alias-border-l1`、`--dsw-alias-label-primary`、
  `--dsw-alias-label-secondary`、`--dsw-alias-brand-primary`、`--dsw-alias-state-error-primary`；
  字体用 `--dsh-font-family-text` / `--dsh-font-family-code`。实现上在 `.cc-root` 定义一层
  `--cc-*` 别名并带 fallback（`var(--dsw-alias-…, #hex)`），其余规则只引用 `--cc-*`，
  这样浅色/深色/自定义主题都能跟界面一致。禁止渐变、硬阴影、粗描边。
- 圆角 ≤ 8px；间距走 4/8/12/16/24/32；字重只用 400 / 600；正文字号 ≥ 12px（元信息 12px，
  正文 13–14px，标题 16px）。
- 图标用内联 SVG，1.5px 线宽。

### 6.1 右侧栏面板（v0.2.0）

除整页视图外，同一份事件流还以紧凑形态挂在 DSH 右侧栏：

```js
// 1) 注册 tab 类型（kind 即 openTabIn 的第二参）
ctx.effect(() => ctx.sidebarRightTabs.register({
  id: 'dsh-claude-cli',
  kind: 'claude-cli',
  priority: 'extension',
  title: () => t('view.label'),
}), 'claude-cli: sidebar tab type');

// 2) 注册右侧栏正文（props 自带 sessionId）
ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
  name: 'sidebar.right.pane.tab',
  key: 'dsh-claude-cli',
  locale: NS,
}, SidebarBody)), 'claude-cli: sidebar body');
```

自动打开（无 UI 的会话头部挂载点）：

```js
ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
  name: 'conversation.session.header.actions',
  id: 'claude-cli-auto-open',
  locale: NS,
  inject: (sessionId) => autoOpenPropsFor(ctx, sessionId), // 同 session 返回同一对象
}, AutoOpen)), 'claude-cli: auto open');
```

状态机（`startAutoOpen`，v0.4.0 起把「待授权」也当作打开理由）：

1. 轮询 `GET /api/dsh-claude-cli/state?sessionId=<sid>&limit=8&after=0`；面板已打开时**照样轮询**
   （否则收不到新的授权请求）。
2. 待授权优先：取最早一条未过期的 `pendingPermission`，键为 `perm:<jobId>:<requestId>`；
   面板未打开时 `openTabIn(sid, 'claude-cli', {})` 并记入 `handled`，3 秒内仍未出现面板则重试，
   最多 2 次（同一 requestId 不重复打扰）。
3. 否则看最新一个 `status ∈ {starting, running}` 的任务：不在 `handled` 时同样打开并记入，
   重试规则一致。
4. 用户运行中手动关掉面板后，同一 job / 同一 requestId 不重开；新的 job 或新的 requestId
   会再次自动打开。
5. 节奏：存在待授权请求，或 60 秒内见过活动 job → 1500ms，否则 6000ms；`document.hidden` 时暂停，
   `visibilitychange` 恢复立刻探测一次；请求失败只 `console.warn` 一次；卸载时清定时器与监听。

整页结果卡会额外渲染 `subtype` 与时间戳（`EventTime`），侧栏紧凑结果行不渲染这两项；整页结果行另加
`cc-result--page` 修饰类。
`tabsIn` 已存在本插件面板时，自动打开仍然轮询 `/state`：新的待授权请求会再次拉起面板（见上）。

**待授权卡片（v0.4.0）**：侧栏与整页共用 `PendingPermissionCard`，两种形态：
侧栏传 `dock: true` → `.cc-permDock` 停靠在面板底部（`.cc-root.cc-side` 的最后一个子节点，1px 上边框、
最大高度 60% 内滚，不遮全屏）；整页视图不传 `dock` → 复用 `VersionModal` 的遮罩（`.cc-modal`，
`position:fixed`，`z-index:2147483000`）居中显示 360px 卡片：

- 360px 卡片：`需要授权` + 关闭（Escape 只隐藏，同一 requestId 不再弹，新的请求重新弹）、
  `任务 · <label>`、工具名（等宽、600）、入参（`<pre>`，最高 240px 内滚）、否决原因、倒计时 `剩余 m:ss`；
- 底部按钮：左「拒绝」（中性边框 + 危险色文字）、右「允许」（品牌色实心，唯一强调色）；
  提交中或倒计时归零即 `disabled`，归零时文案改为「已超时」；
- 点击后 `POST /permission`，成功后清空本地锁定并重新 `GET /state`；409 / 404 只把错误文案显示在卡片内，
  不关闭卡片；同一 requestId 的按钮在整页与侧栏之间共享 `resolvedPermissionIds` 锁定，避免重复提交。

紧凑布局（320–460px）：

```
┌ 状态条 40px：状态点 · 文案 · 已运行时长 · N 轮 · $x.xx · 取消（仅运行中） ┐
├ 活动条（sticky）：正在执行 Bash · npm test / 正在写 a.ts / 思考中… ────────┤
├ 任务 chips（jobs>1）：状态点 + 截断 label，点选即 pin，不再自动跟新任务 ────┤
├ 时间线（独立滚动）：终端行（工具 / 正文 / 思考 / 权限 / init）──────────────┤
│  诊断 (N) 折叠：notice(非 error) / log / 孤立 tool_result / 未知事件 ──────┤
└ 结果行：完成/失败 · 正文最高 360px 内滚 · meta · 复制 ─────────────────────┘
```

- 工具行：同 `toolId` 的 `tool_result` 合并；`⏺ 名称(摘要)` + 右侧耗时，结果用缩进 `⎿` 预览
  前 3 行 / 200 字，失败转危险色；展开显示 input JSON 与完整结果（最高 280px 内滚）。
- 自动跟随：距底 ≤32px 贴底；上滚显示「N 条新事件 · 回到最新」；切换 job 时重置。
- 空态：无任务 → 「本会话还没有 Claude 任务」+ 发起方式；有任务未选中 → 选择提示；
  启动中无事件 → 「正在启动 Claude Code…」。
- 整页视图保持原两栏布局，终端行与待授权卡片复用同一组组件（`TermRow` / `ToolStep` / `ResultCard` /
  `PendingPermissionCard`），字号随列宽自适应而非各写一套。
<!-- @AI-Begin Cp6sN 20261118 Claude Code -->
- 紧凑工具步骤的 `<pre>` 改为 `white-space:pre-wrap` + `overflow-wrap:anywhere`（与 `.cc-pre` 基类一致），
  避免 320–420px 侧栏出现横向滚动条。
- 宿主未提供 `sidebarRightTabs`（旧版 DSH）时不注册 tab 类型与正文插槽，只保留整页 `conversation.view`；
  `sidebarRight` 的 `openTabIn` / `tabsIn` 缺失时也不挂自动打开 watcher，缺失只 `console.warn` 一次。
- 整页头部在宿主提供 `sidebarRight.openTabIn` 且有 `sessionId` 时显示「在右侧栏打开」按钮，
  点击调用 `openTabIn(sessionId, 'claude-cli')`；它给用户一条显式回侧栏的路径，与「手动关闭后同一 job 不自动重开」互补。
<!-- @AI-End Cp6sN 20261118 Claude Code -->
<!-- @AI-Begin Cn6xQ 20261118 Claude Code -->
**版本提示弹窗**：整页视图与右侧栏挂载时按 6 小时节流请求 `/version`（`localStorage` 记录上次检查时间），
`hasUpdate=true` 且该版本未被「不再提示」时弹出 `VersionModal`：半透明遮罩 + 360px 居中卡片，
展示当前/最新版本与 `npm i -g @anthropic-ai/claude-code@latest`，可复制、稍后、忽略该版本；
点击遮罩或按 Escape 关闭后本会话不再自动弹，头部保留「有新版 x.y.z」徽标可重新打开。
所有 `localStorage` 读写与请求失败均静默，不打断面板。
<!-- @AI-End Cn6xQ 20261118 Claude Code -->

<!-- @AI-Begin Jt3Wx 20261203 Claude Code -->
### 6.2 设置页（`settings.section`）

```js
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'claude-cli',
  order: 20,
  label: () => t('settings.nav'),
  locale: NS,
}, ClaudeCliSettingsPage));
```

- 组件 `function ClaudeCliSettingsPage()` 不依赖宿主 props，挂载即 `GET /config`；加载失败在
  错误条里提供「重新加载」。
- 表单分四组：基础（路径 / 模型 / effort / 权限 / 权限中继）、工具与提示（放行/禁用工具、
  追加系统提示）、预算与超时（花费上限、硬超时、偏久提醒）、运行与保留（增量输出、任务数、
  事件上限、轮询间隔）。每个字段都有中文标签与一行说明。
- 保存 `POST /config`，body 为 `{ config: <完整表单值> }`；成功后用响应 `config` 刷新本地状态，
  并提示「插件会重新加载以生效」。`canSave:false` 时禁用保存并提示手工编辑 `cordis.patch.yml`。
- 开关使用 `<button role="switch" aria-checked>`；输入控件都有 `aria-label` 或 `<label for>`。
- 样式根节点为 `.cc-cfg`，颜色/字体只消费 `.cc-root,.cc-cfg` 上定义的 `--cc-*` 别名，
  新增类名统一 `cc-cfg*` 前缀。
<!-- @AI-End Jt3Wx 20261203 Claude Code -->

## 7. 代码约定（两端共同）

1. 每个新增代码块用 `// @AI-Begin <5位ID> <yyyyMMdd> DSH` / `// @AI-End <同ID> <同DATE> DSH`
   成对包裹；同一文件内每个逻辑块一个独立 ID，日期 `20261113`。
2. 注释用中文；导出的函数写 JSDoc（`@param` / `@returns`）。
3. 不引入第三方依赖；不要 `require` 除 `react`（Client）与 `node:*`（Host）之外的东西。
4. 任何异步失败都要收敛成可见状态（`error`/`notice`/HTTP 错误体），不得静默。
5. Host `apply(ctx, config)` 必须同步返回、不抛错；`webServer` 等服务缺失时降级并 `logger.warn`。
6. 文件职责：
   - `index.js`：插件入口（`inject = ['tools', 'webServer']`、注册工具/路由/生命周期）
   - `lib/text.js`：文本工具（`oneLine` / `truncate` / `messageOf` / `isPlainObject` / 时间与金额格式化）
   - `lib/cli.js`：claude 可执行文件探测与版本探测
   - `lib/parse.js`：`stream-json` NDJSON 解析 → 事件
   - `lib/jobs.js`：任务记录、环形事件缓冲、进程启动/取消/超时
   <!-- @AI-Begin Ku4Yz 20261203 Claude Code -->
   <!-- @AI-Begin Kq8zM 20261214 Claude Code -->
   - `lib/routes.js`：8 条路由 + HTTP 辅助
   <!-- @AI-End Kq8zM 20261214 Claude Code -->
   - `lib/config-edit.js`：设置页的 patch 校验与 `configEditor` 落盘
   <!-- @AI-End Ku4Yz 20261203 Claude Code -->
   - `lib/tool.js`：`claude_cli` 工具定义与返回文本组装
   - `client.js`：会话页事件流面板

## 8. 安装、重载与验证事实（本机实测）

1. 安装：`plugin_manager install_bundle`，target 传目录绝对路径 `D:\ai-product\dsh-plugins\dsh-claude-cli`，会以 pnpm link 进 desktop profile。
2. **运行中的 DSH 不会因为文件 mtime 变化重载 Host 插件**：改完 Host 代码必须 `remove_bundle` 再 `install_bundle`（返回 `application: "applied"`）。判据：重装后 `/api/dsh-claude-cli/health` 的 `jobs.total` 归零，说明是新建的 registry 与模块世代。
3. Client 半（`client.js`）改动需要刷新页面才生效；slot id 不变**不能**推断新代码已加载。
4. 展示元数据（Plugin Manager / 设置页在插件未激活时也会读）：`locale/en.json` 与 `locale/zh.json` 的 `meta.title` / `meta.description`；`package.json` 必须导出 `./locale/*.json` 与 `./icon` 并把它们列进 `files`；图标为包内原创 SVG（≤256KiB）。
5. 验证边界：本机 GUI `http://127.0.0.1:61064` 无 token 访问返回 `401 dsh web authentication required`，规范禁止为拿截图另起浏览器、搜 token、改 HOME。面板只能验到：`node --check` 与测试全绿 + manifest 完整 + live Client slot（`cordis_inspect_query` client/Slots/listSubTree，root=`conversation.view`，期望出现 `claude-cli` order 100）+ 数据面（`/health`、`/state`、`/detect`）。视觉呈现需用户自己打开页面确认。
6. 面板颜色消费宿主 `--dsw-alias-*` token（`.cc-root` 上再定义一层 `--cc-*` 别名带 fallback），因此跟随界面的浅色/深色主题，不再硬编码色板。视觉呈现仍需用户在自己已认证的页面里确认（本机无浏览器控制）。

<!-- @AI-Begin Ct3Zc 20261116 Claude Code -->
## 9. 权限中继（可选）

默认关闭：`permissionMode` 仍为 `bypassPermissions`、`permissionPrompts` 仍为 `none`，行为与之前完全一致。
开启后有两种审批入口：**面板卡片（用户点）** 与 `claude_cli_permission` 工具（模型调），前者优先。

### 9.1 开启方式

- 单次：`claude_cli({ ..., permissionRelay: true })`；
- 全局：插件配置 `permissionRelay: true`（`cordis.patch.yml`）；
- `permissionRelay` 只决定「审批请求发给谁」。默认 `bypassPermissions` 不会产生审批请求，需要同时把
  `permissionMode` 调到 `acceptEdits` 等真正会询问的模式；
- 需要审批时建议 `run_in_background: true`：前台调用会一直等到任务结束，主任务没有机会调用审批工具。

### 9.2 argv 变化

中继开启时，`claude` argv 在原有参数基础上追加：

```
--permission-prompts host
--permission-prompt-tool mcp__dsh_perm__approve
--mcp-config <绝对路径>
```

其中 `--mcp-config` 指向任务中继目录下的 `mcp.json`（内容见 9.3）。**不追加** `--strict-mcp-config`，
以免屏蔽用户自己的 MCP 配置。spawn 环境变量额外带 `CCCLI_RELAY_DIR=<中继目录>`。

### 9.3 文件队列协议

每个任务一个目录：`<os.tmpdir()>/dsh-cccli-relay/<jobId>/`。插件启动任务时创建目录并写入 `mcp.json`：

```json
{
  "mcpServers": {
    "dsh_perm": {
      "command": "<node 可执行文件>",
      "args": ["<包内 lib/perm-server.mjs 绝对路径>"],
      "env": { "CCCLI_RELAY_DIR": "<中继目录绝对路径>" }
    }
  }
}
```

`lib/perm-server.mjs` 是一个极小的 MCP stdio server（零第三方依赖，手写 JSON-RPC），只暴露 `approve` 工具。

- 请求文件 `req-<requestId>.json`，由 MCP server 写入：
  ```json
  { "requestId": "r...", "toolName": "Bash", "input": { "...": "..." },
    "toolUseId": "toolu_...", "reason": "", "at": 1763000000000, "timeoutMs": 600000 }
  ```
- 决定文件 `dec-<requestId>.json`，由插件写入：
  ```json
  { "behavior": "allow", "updatedInput": { "...": "..." } }
  ```
  或
  ```json
  { "behavior": "deny", "message": "中文原因" }
  ```
- 插件在任务运行期间每 150ms 扫描 `req-*.json`（每个 requestId 只处理一次），把新请求登记为待审批，
  并发出 `permission` 事件：
  `{ type:'permission', phase:'request', requestId, toolName, input, toolUseId, reason, at }`
  （`input` 为 `JSON.stringify` 后按 4000 字符截断的文本）。
- MCP server 写入请求后每 200ms 轮询 `dec-<requestId>.json`，默认最长等 600 秒；
  `CCCLI_RELAY_TIMEOUT_MS` / `CCCLI_RELAY_POLL_MS` 可覆盖（仅供测试，生产不要改）。
- `timeoutMs` 由 MCP server 按自己的等待上限写进请求；宿主据此算出
  `expiresAt = at + timeoutMs`（`at` 为未来时间时按收到时刻钳制），面板拿它做倒计时。
  超时后宿主自己写拒绝决定并标记 `expired:true`，避免「MCP 已拒绝、面板还在等」。
- 两侧都使用「先写 `.tmp` 再 rename」的原子写，避免读到半截 JSON。

### 9.4 `/state` 与事件

- `GET /state` 顶层新增 `pendingPermission`：`null` 或选中任务最早的待审批请求
  `{ requestId, toolName, input, toolUseId, expiresAt, reason, at }`（`input` 为截断后的 JSON 文本，
  面板直接展示，不再二次序列化）；
- `JobSummary` 同样新增 `pendingPermission`（见 §3）；
- 审批决定后追加 `permission` 事件：
  `{ type:'permission', phase:'decision', requestId, toolName, decision:'allow'|'deny', message, expired? }`，
  超时自动拒绝时额外带 `expired:true`。

### 9.5 工具 `claude_cli_permission` 与面板审批

两者共用 `registry.resolvePermission(jobId, requestId, decision, message)`，只是入口不同：
工具给模型用，`POST /permission`（§5.6）给面板用。授权类操作**必须**有用户可点的界面入口，
不能只依赖模型调用工具。

```js
{
  name: 'claude_cli_permission',
  parameters: {
    jobId: string,                    // 必填
    requestId?: string,               // 省略时取该任务最早的待审批请求
    decision: 'allow' | 'deny',       // 必填
    message?: string                  // 拒绝原因，回传给 Claude
  }
}
```

返回中文文本：`已批准 <toolName>（job_xxx）；Claude 将继续执行` / `已拒绝 ...`；
任务不存在、没有待审批请求或参数非法时返回说明性文本，不抛异常。

### 9.6 超时与失败语义

- **默认拒绝**：MCP server 等待超时（600s）或中继目录不可用/不可写时，返回
  `{behavior:'deny', message:'审批超时/通道不可用'}` 并置 `isError:true`；
- **宿主侧过期**：扫描时若 `expiresAt` 已过，宿主写 `{behavior:'deny', message:'等待用户授权超时，已自动拒绝'}`
  并追加 `decision:'deny', expired:true` 的 permission 事件；随后对同一 requestId 调
  `resolvePermission` 返回 `code:'expired'`（路由映射 409），面板不会把已失效请求显示成可点的「允许」；
- 已处理与已过期的 requestId 记在任务内存表（上限 200 条，超出淘汰最旧），用于区分
  `already_decided` / `not_found`；
- 决定文件格式非法时同样拒绝，绝不默认放行；
- 任务终结（close / kill / timeout / 启动失败）时：对仍待审批的请求写
  `{behavior:'deny', message:'任务已结束，权限请求自动拒绝'}`，然后 `clearInterval` 并删除整个中继目录；
- 扫描/写入失败会落成 `notice`（level `warn`）事件，不静默吞错。
<!-- @AI-End Ct3Zc 20261116 Claude Code -->
