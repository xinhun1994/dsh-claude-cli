# dsh-claude-cli

在 DSH 里把开发任务委派给本机 **Claude Code CLI**，并在会话页用一个**事件流面板**实时看它
在做什么：思考、工具调用、命令输出、最终结果；结果同时回传给主任务。

> 与 `dsh-claude-delegate` 的区别：本插件不依赖 Claude Agent SDK，直接 `spawn` 本机 `claude`
> 可执行文件并解析 `--output-format stream-json`，零第三方依赖；面板走回环 HTTP 路由轮询，
> 不占用 RPC 通道。

## 一、它提供什么

| 能力 | 位置 |
| --- | --- |
| `claude_cli` 工具 | Host（模型可调用，前台等待或后台作业） |
<!-- @AI-Begin Rd1Za 20261116 Claude Code -->
| `claude_cli_permission` 工具 | Host（权限中继：批准/拒绝子任务等待的权限请求） |
<!-- @AI-End Rd1Za 20261116 Claude Code -->
| `claude-cli-delegation` 技能 | Host（任务书模板、前置检查、验收规程） |
| `parallel-dev` 技能 | Host（并行开发编排：worktree 判断、并行分派、集成收尾；从旧插件移植） |
| 「Claude Code」事件流视图 | Client（`conversation.view`，order 100） |
<!-- @AI-Begin Rd7mS 20261118 Claude Code -->
| 自动检查 Claude Code CLI 新版本并提示升级 | Client + Host（`/version` 对比 npm registry，有新版时弹窗给出升级命令） |
<!-- @AI-End Rd7mS 20261118 Claude Code -->
<!-- @AI-Begin Re2nT 20261118 Claude Code -->
<!-- @AI-Begin Lv5Za 20261203 Claude Code -->
<!-- @AI-Begin Fk9qZ 20261214 Claude Code -->
| 8 条回环路由 | `/api/dsh-claude-cli/{health,state,cancel,permission,permission-mode,detect,version,config}`（`config` 单条路由同时处理 GET/POST） |
<!-- @AI-End Fk9qZ 20261214 Claude Code -->
<!-- @AI-End Lv5Za 20261203 Claude Code -->
<!-- @AI-End Re2nT 20261118 Claude Code -->
<!-- @AI-Begin Lw8Ab 20261203 Claude Code -->
| 设置页 | Client（`settings.section`，id `claude-cli`，order 20）+ Host（`GET/POST /config`，写回 `cordis.patch.yml`） |
<!-- @AI-End Lw8Ab 20261203 Claude Code -->
| 面板内批准 / 拒绝权限 | Client + Host（待授权卡片 + `POST /permission`，任务跑着也能点） |
| 展示元数据 / 图标 | `locale/{zh,en}.json`（`meta.title` / `meta.description`）+ `icon.svg`（未激活时 Plugin Manager 也能读） |

## 二、安装

```bash
# 在工作区里开发时用本地目录安装（会 link 进 desktop profile）
# 通过 plugin_manager 的 install_bundle，target 传目录绝对路径：
#   D:\ai-product\dsh-plugins\dsh-claude-cli
```

依赖：本机需装好 Claude Code CLI（`npm i -g @anthropic-ai/claude-code`）并完成登录。
插件会自动探测可执行文件；探测不到时 `/health` 与面板都会显示具体原因。

## 三、配置（`cordis.patch.yml`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `claudePath` | `''` | 显式指定可执行文件；留空自动探测 |
| `model` / `effort` | `''` | 默认模型 / 思考强度 |
| `permissionMode` | `bypassPermissions` | `acceptEdits` / `auto` / `bypassPermissions` / `manual` / `dontAsk` / `plan` |
| `permissionPrompts` | `none` | 非交互模式下无人应答的权限提示：`none` 直接拒绝，避免任务卡死 |
<!-- @AI-Begin Rd2Ab 20261116 Claude Code -->
| `permissionRelay` | `false` | 开启权限中继：需要审批时暂停并等主任务用 `claude_cli_permission` 审批 |
<!-- @AI-End Rd2Ab 20261116 Claude Code -->
| `allowedTools` / `disallowedTools` | `[]` | 默认放行 / 禁用工具 |
| `appendSystemPrompt` | `''` | 追加系统提示 |
| `maxBudgetUsd` | `0` | 单次花费上限（0 = 不限） |
<!-- @AI-Begin Hn9Ja 20261203 Claude Code -->
| `timeoutMs` | `0` | 硬超时（0 = 不限，默认不限制） |
| `warnTimeoutMs` / `warnIntervalMs` | `300000` / `120000` | 任务偏久只提醒、不终止（阈值 / 重复间隔） |
<!-- @AI-End Hn9Ja 20261203 Claude Code -->
| `includePartialMessages` | `false` | token 级增量（更实时，事件更多） |
| `maxJobs` / `eventLimit` | `30` / `5000` | 内存任务数 / 单任务事件环形缓冲上限 |
| `pollMs` | `900` | 面板轮询间隔 |
<!-- @AI-Begin Xk15oO 20261217 Claude Code -->
| `trustedAddresses` | `[]` | 面板路由额外放行的来源地址；`[]` = 只认本机回环（见「九、非回环部署」） |
<!-- @AI-End Xk15oO 20261217 Claude Code -->

<!-- @AI-Begin Md3Tz 20261116 Claude Code -->
> `permissionMode` 默认 `bypassPermissions`：委派场景下默认全放行。headless 没有审批面（`permissionPrompts:
> 'none'`），需要更保守时按次传 `acceptEdits`——此时 cwd 之外的工具调用会被自动拒绝，可再把要用的工具
> 加进 `allowedTools` 白名单。
<!-- @AI-End Md3Tz 20261116 Claude Code -->

<!-- @AI-Begin Mx2Bc 20261203 Claude Code -->
### 面板设置页

DSH「设置 → Claude Code」（`settings.section`，order 20）可以图形化编辑上表全部配置项，
表单分为基础、工具与提示、预算与超时、运行与保留四组：

- 读取走 `GET /api/dsh-claude-cli/config`，同时拿到当前配置与默认值（「恢复默认」用）；
- 保存走 `POST /api/dsh-claude-cli/config`（body `{ config }`），Host 通过
  `configEditor.edit(ctx.fiber.entry, () => next)` 把完整配置写回当前 profile 的 `cordis.patch.yml`；
  保存后插件会重新加载，之后启动的新任务立即使用新配置；
- 宿主未提供 `configEditor` 时保存按钮禁用，页面提示手工编辑 `cordis.patch.yml`。
<!-- @AI-End Mx2Bc 20261203 Claude Code -->

### 插件版本与升级

设置页最底部显示本插件（`dsh-claude-cli`）的版本区：本地版本、GitHub Release 最新版本与更新状态；
有新版本时可一键升级（`window.confirm` 二次确认后调用升级接口）。检测与升级由 `dsh-plugin-groups`
提供的版本中心同源路由统一完成，本插件不重复实现下载与校验：

- `GET /api/dsh-plugin-groups/versions/list`
- `POST /api/dsh-plugin-groups/versions/upgrade`（body `{ "name": "dsh-claude-cli" }`）

未安装 `dsh-plugin-groups` 或路由不可用时，版本区降级显示「版本中心未启用」，不影响设置页其它功能。

## 四、工具用法

```jsonc
// 前台：等它做完，直接拿最终结果
{ "task": "给登录页加一个记住我勾选框，完成后跑 npm test 并贴出输出", "cwd": "D:\\work\\demo" }

// 后台：长任务，随后用 job_output 取回
{ "task": "把 utils 目录迁移到 TypeScript", "cwd": "D:\\work\\demo", "run_in_background": true }
```

返回文本带固定页脚（`session` / `job` / `model` / `permission` / `turns` / `cost` / `duration` /
`tools` / `cwd` / `status`），主任务据此判断成败。续接同一会话用 `resume: "<session uuid 或 latest>"`。

## 五、面板

会话页视图切换栏里的「Claude Code」：

- 左栏：本会话发起过的任务（状态 / 耗时 / 花费），可切换查看；
- 右栏：选中任务的**终端 transcript**——`$ claude -p …` 起头，`⏺` 是动作、缩进 `⎿` 是输出、
  `✻` 是思考；工具行右侧显示耗时，失败转红，点标题展开入参与完整输出；
- 头部：claude 探测状态、重新探测、取消当前任务、复制 session id；
- 自动跟随最新事件，上滚即暂停并出现「回到最新」。

右侧栏（v0.2.0 起）：任务进入 starting/running 时自动在会话右栏打开紧凑面板，无需切到整页视图。

- 状态条：状态点、已运行时长、轮次、花费，运行中可一键取消；
- 活动条：实时显示「正在执行 Bash · npm test」「正在写 src/a.ts」「思考中…」等；
- 任务 chips：多任务时点选切换（选中后不再自动跟随新任务）；
- 时间线：与整页同一套终端行，工具结果并入工具行预览，思考默认折叠，诊断类事件收进底部折叠；
- 结果行：`⏺ 已完成` + 轮次/花费/耗时，正文最高 360px 内滚，可复制；
- 距底 32px 内自动跟随，上滚显示「N 条新事件 · 回到最新」。

**待授权卡片（v0.4.0）**：开启权限中继后，子任务卡在权限请求上时，右侧栏会自动拉起
「Claude CLI」面板，并在面板底部停靠一张授权卡片（1px 上边框、最高 60% 内滚，不遮挡其它界面）：
显示任务、工具名、入参、原因与倒计时「剩余 9:58」，底部左「拒绝」右「允许」。点完立即
`POST /permission` 并刷新，子任务继续跑；超时归零后按钮禁用，卡片显示「已超时」。整页视图里
同一请求以居中弹窗呈现（Escape 仅隐藏），两个入口共享锁定状态，不会重复提交。

## 六、开发

```bash
node --check index.js
npm test            # 单测（不依赖真 claude）
node test/e2e.mjs   # 真实跑一次 claude（需要本机已登录）
```

契约见 `CONTRACT.md`（Host 与 Client 的唯一事实来源）。

<!-- @AI-Begin Rd3Ac 20261116 Claude Code -->
## 七、权限中继（可选）

默认关闭，保持 `permissionMode: bypassPermissions` 全放行。需要管控时：

- 单次开启：`claude_cli({ "task": "...", "permissionRelay": true })`；或插件配置 `permissionRelay: true`；
- `permissionRelay` 只决定审批请求发给谁；默认的 `bypassPermissions` 不会产生审批，需要同时把
  `permissionMode` 调到 `acceptEdits` 等会询问的模式；
- **面板审批（推荐）**：请求一出现，右侧栏自动拉起「Claude CLI」面板并弹出待授权卡片
  （任务 / 工具 / 入参 / 倒计时 / 允许·拒绝）。用户点完即写回决定，子任务继续；超时后卡片显示「已超时」
  并禁用按钮。整页视图同样有这张卡片，无需手动切面板；
- **工具审批**：任务暂停时页脚会出现 `pending: <工具名>（用 claude_cli_permission 审批后继续）`，
  `/state` 的 `pendingPermission` 也会给出最早一条；此时调用 `claude_cli_permission`
  （`jobId` 必填，`requestId` 省略取最早一条，`decision` 为 `allow` / `deny`，拒绝时用 `message` 写清原因）；
- 等待审批期间建议使用 `run_in_background: true`，否则前台调用会一直阻塞到任务结束。
<!-- @AI-Begin Rl9Dm 20261116 DSH -->
- 拒绝时 `message` 请写成「权限请求被主任务拒绝：<原因>」这类明确措辞：Claude Code 会把它当作该次工具调用的结果回显，
  措辞含糊容易被模型误当成文件内容继续猜（实测出现过“这难道是文件第一行？”的误读）。
<!-- @AI-End Rl9Dm 20261116 DSH -->

协议细节（文件队列、超时与默认拒绝语义）见 `CONTRACT.md` §9。
<!-- @AI-End Rd3Ac 20261116 Claude Code -->

<!-- @AI-Begin Gl4tR 20261214 Claude Code -->
### 会话级权限模式

右侧栏「Claude Code」面板最底部常驻一个「权限模式」下拉选择器，六档固定顺序：
`acceptEdits`、`auto`、`bypassPermissions`、`manual`、`dontAsk`、`plan`，默认取插件配置 `permissionMode`（缺省 `bypassPermissions`），按 DSH 会话独立保存在内存中。

- 会话没有显式选择过时回退插件配置的 `permissionMode`（缺省 `bypassPermissions`）；会话选择优先于插件配置里的 `permissionMode`
  （配置项保留为「无会话上下文时的兜底 + 设置页默认值」）；
- 只影响该会话**之后新启动**的任务，已在跑的任务不受影响（CLI 进程起来后模式改不了）；
  状态只存在内存里，不写 `cordis.patch.yml`，重启 DSH 后回退为插件配置 `permissionMode`（缺省 `bypassPermissions`）；
- 审批面按模式决定：

  | 会话模式 | `--permission-prompts` | 权限中继 MCP |
  |---|---|---|
  | acceptEdits / auto / manual | `host` | 开（`--permission-prompt-tool mcp__dsh_perm__approve` + `--mcp-config`） |
  | bypassPermissions / dontAsk / plan | `none` | 关 |

- 接口：`POST /api/dsh-claude-cli/permission-mode`，body
  `{ "sessionId": "sess_abc", "permissionMode": "plan" }`，成功返回 `{ ok:true, sessionId, permissionMode }`；
  `GET /api/dsh-claude-cli/state` 顶层同时返回 `permissionMode: string`（默认取插件配置 `permissionMode`，缺省 `bypassPermissions`），面板据此渲染选择器。
<!-- @AI-End Gl4tR 20261214 Claude Code -->

<!-- @AI-Begin Rd4Ad 20261116 Claude Code -->
## 八、已知限制
<!-- @AI-End Rd4Ad 20261116 Claude Code -->

- 只支持 `--print` 非交互模式；交互式 TUI 不进面板。
<!-- @AI-Begin Rd5Ae 20261116 Claude Code -->
- 默认全放行（`permissionPrompts=none`）：需要放行的工具请用 `allowedTools`、提高 `permissionMode`，
  或开启 `permissionRelay` 后在面板卡片 / `claude_cli_permission` 里审批（见上）。
<!-- @AI-End Rd5Ae 20261116 Claude Code -->
- 宿主沙箱可能禁止 claude 的 Bash/PowerShell 工具起孙进程（EPERM）；此时它能读写的只有文件工具。

<!-- @AI-Begin Xk16pP 20261217 Claude Code -->
## 九、非回环部署（局域网 / Tailscale / 容器）

面板的 8 条路由默认**只接受本机回环**来源（`127.0.0.1` / `::1`）。当宿主把 Web 监听在非回环地址
（例如 Tailscale IP、局域网 IP、容器网络），浏览器请求的 `remoteAddress` 不再是回环地址，面板会显示
「仅允许本机回环地址访问该接口」。此时把该地址加入 `trustedAddresses` 即可，**工具调用不受影响，只有面板取数受此限制**：

```yaml
- id: claude-cli
  name: 'dsh-claude-cli'
  config:
    trustedAddresses:
      - '100.73.254.60'
      - '192.168.31.0/24'
```

支持两种写法：

| 写法 | 示例 | 说明 |
| --- | --- | --- |
| 精确地址 | `100.73.254.60`、`fd7a:115c:a1e0::1` | IPv4 / IPv6 均可，大小写不敏感 |
| IPv4 CIDR | `192.168.31.0/24`、`100.64.0.0/10` | 只支持 IPv4；IPv6 请用精确地址 |

行为约定：

- 默认 `[]` 时与未加此配置的旧版**完全一致**，安全边界不变；
- `sec-fetch-site: cross-site` 仍一律拒绝，即使地址已放行（挡住别的网页借道该端口）；
- 非法规则在配置期被丢弃并写 `logger.warn`，不会意外放宽；
- 走 https 反向代理时 `remoteAddress` 是**代理**的地址，需放行代理地址（本插件不读
  `X-Forwarded-For`：该头可被伪造，不能作为鉴权依据）；
- 设置页保存配置时会保留 `trustedAddresses`（值为字符串数组）。
<!-- @AI-End Xk16pP 20261217 Claude Code -->
