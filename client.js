// @AI-Begin Cc7vQ 20261113 DSH
/**
 * `dsh-claude-cli` 的 Client 半：会话页「Claude Code」事件流面板。
 *
 * 面板做四件事：
 * 1. 顶部显示 Claude 可执行文件状态（/health）、重新探测、取消当前任务；
 * 2. 左栏列出本会话发起的 claude_cli 任务（Host 按 sessionId 过滤），含状态 / 耗时 / 花费；
 * 3. 右栏按 `seq` 增量拉取选中任务的事件，逐类渲染 11 种事件；
 * 4. 自动跟随最新事件，用户上滚超过 32px 暂停并给「回到最新」。
 *
 * 全部数据走 Host 的仅回环路由 `/api/dsh-claude-cli/*`（契约 §5），不使用 `ctx.connection`。
 */
window.__ModuleLoader__.load({
  id: 'dsh-claude-cli',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { Fragment, useCallback, useEffect, useMemo, useRef, useState } = React;
    // @AI-End Cc7vQ 20261113 DSH

    // @AI-Begin Ns3wK 20261113 DSH
    /** 语言命名空间（契约 §1）。 */
    const NS = 'dsh-claude-cli';
    /** 会话页视图 id（契约 §1）。 */
    const VIEW_ID = 'claude-cli';
    /** 视图排序（契约 §1 固定 100）。 */
    const VIEW_ORDER = 100;
    /** 路由前缀，与 Host 半一致（契约 §5）。 */
    const ROUTES = '/api/dsh-claude-cli';
    /** 样式表 id，插件重载时复用/替换同一份。 */
    const STYLE_ID = 'dsh-claude-cli-style';
    /** 无 `/health` 配置时的轮询间隔（契约 §6 缺省 900ms）。 */
    const DEFAULT_POLL_MS = 900;
    /** 没有进行中任务时的空闲轮询间隔（契约 §6 固定 5000ms）。 */
    const IDLE_POLL_MS = 5000;
    /** 处于「进行中」的任务状态（契约 §3）。 */
    const ACTIVE_STATUSES = ['starting', 'running'];
    /** 每 N 次状态轮询刷新一次 `/health`，避免 900ms 内打两条请求。 */
    const HEALTH_EVERY = 6;
    /** 面板本地最多保留的事件条数，超出丢最旧的（服务端仍有完整环形缓冲）。 */
    const MAX_LOCAL_EVENTS = 2000;
    /** 单次 `/state` 拉取的事件上限（契约 §5.2 上限 1000）。 */
    const EVENT_LIMIT = 400;
    /** 自动跟随的容差：距底部超过该像素即视为「用户上滚」。 */
    const FOLLOW_THRESHOLD_PX = 32;
    /** 临时提示的默认停留时间。 */
    const NOTICE_MS = 4000;
    // @AI-End Ns3wK 20261113 DSH

    // @AI-Begin Qz4mN 20261118 Claude Code
    /** 右侧栏面板类型：`sidebarRightTabs.register` 的 kind，也是 `openTabIn` 的入参。 */
    const SIDEBAR_KIND = 'claude-cli';
    /** 自动打开轮询：60 秒内见过活动任务时的快节奏（ms）。 */
    const AUTO_OPEN_FAST_MS = 1500;
    /** 自动打开轮询：长期无活动任务时的慢节奏（ms）。 */
    const AUTO_OPEN_SLOW_MS = 6000;
    /** 活动任务的记忆窗口：超过该时长未见活动任务即降速（ms）。 */
    const AUTO_OPEN_ACTIVE_WINDOW_MS = 60000;
    /** `openTabIn` 后确认面板出现的重试间隔（ms）。 */
    const AUTO_OPEN_RETRY_MS = 3000;
    /** `openTabIn` 最多额外重试次数（失败后保持 handled，避免死循环）。 */
    const AUTO_OPEN_RETRY_MAX = 2;
    // @AI-End Qz4mN 20261118 Claude Code

    // @AI-Begin Xn5Hb 20261203 Claude Code
    /** 设置页字段缺省值：`/config` 暂时不可用时也能渲染完整表单。 */
    const CONFIG_FALLBACK = Object.freeze({
      claudePath: '',
      model: '',
      effort: '',
      permissionMode: 'bypassPermissions',
      permissionPrompts: 'none',
      permissionRelay: false,
      allowedTools: [],
      disallowedTools: [],
      appendSystemPrompt: '',
      maxBudgetUsd: 0,
      timeoutMs: 0,
      warnTimeoutMs: 300000,
      warnIntervalMs: 120000,
      includePartialMessages: false,
      maxJobs: 30,
      eventLimit: 5000,
      pollMs: 900,
    });

    /** effort 下拉选项。 */
    const EFFORT_OPTIONS = Object.freeze([
      { value: '', labelKey: 'settings.option.default' },
      { value: 'low', labelKey: 'settings.mode.low' },
      { value: 'medium', labelKey: 'settings.mode.medium' },
      { value: 'high', labelKey: 'settings.mode.high' },
      { value: 'xhigh', labelKey: 'settings.mode.xhigh' },
      { value: 'max', labelKey: 'settings.mode.max' },
    ]);

    /** permissionMode 下拉选项（带中文说明）。 */
    const PERMISSION_MODE_OPTIONS = Object.freeze([
      { value: 'acceptEdits', labelKey: 'settings.mode.acceptEdits' },
      { value: 'auto', labelKey: 'settings.mode.auto' },
      { value: 'bypassPermissions', labelKey: 'settings.mode.bypassPermissions' },
      { value: 'manual', labelKey: 'settings.mode.manual' },
      { value: 'dontAsk', labelKey: 'settings.mode.dontAsk' },
      { value: 'plan', labelKey: 'settings.mode.plan' },
    ]);

    /** permissionPrompts 下拉选项。 */
    const PERMISSION_PROMPT_OPTIONS = Object.freeze([
      { value: 'none', labelKey: 'settings.mode.none' },
      { value: 'host', labelKey: 'settings.mode.host' },
    ]);
    // @AI-End Xn5Hb 20261203 Claude Code

    // @AI-Begin Yr7Jc 20261203 Claude Code
    /** 设置页分组：标题 + 说明 + 字段（顺序即表单顺序）。 */
    const SETTINGS_GROUPS = Object.freeze([
      {
        key: 'basic',
        titleKey: 'settings.group.basic',
        hintKey: 'settings.group.basicHint',
        fields: [
          { key: 'claudePath', kind: 'text', labelKey: 'settings.field.claudePath', hintKey: 'settings.field.claudePathHint', placeholderKey: 'settings.field.claudePathPlaceholder' },
          { key: 'model', kind: 'text', labelKey: 'settings.field.model', hintKey: 'settings.field.modelHint' },
          { key: 'effort', kind: 'select', labelKey: 'settings.field.effort', hintKey: 'settings.field.effortHint', options: EFFORT_OPTIONS },
          { key: 'permissionMode', kind: 'select', labelKey: 'settings.field.permissionMode', hintKey: 'settings.field.permissionModeHint', options: PERMISSION_MODE_OPTIONS },
          { key: 'permissionPrompts', kind: 'select', labelKey: 'settings.field.permissionPrompts', hintKey: 'settings.field.permissionPromptsHint', options: PERMISSION_PROMPT_OPTIONS },
          { key: 'permissionRelay', kind: 'switch', labelKey: 'settings.field.permissionRelay', hintKey: 'settings.field.permissionRelayHint' },
        ],
      },
      {
        key: 'tools',
        titleKey: 'settings.group.tools',
        hintKey: 'settings.group.toolsHint',
        fields: [
          { key: 'allowedTools', kind: 'list', labelKey: 'settings.field.allowedTools', hintKey: 'settings.field.allowedToolsHint' },
          { key: 'disallowedTools', kind: 'list', labelKey: 'settings.field.disallowedTools', hintKey: 'settings.field.disallowedToolsHint' },
          { key: 'appendSystemPrompt', kind: 'textarea', labelKey: 'settings.field.appendSystemPrompt', hintKey: 'settings.field.appendSystemPromptHint' },
        ],
      },
      {
        key: 'budget',
        titleKey: 'settings.group.budget',
        hintKey: 'settings.group.budgetHint',
        fields: [
          { key: 'maxBudgetUsd', kind: 'number', min: 0, step: 0.5, zeroUnlimited: true, labelKey: 'settings.field.maxBudgetUsd', hintKey: 'settings.field.maxBudgetUsdHint' },
          { key: 'timeoutMs', kind: 'number', min: 0, step: 1000, zeroUnlimited: true, labelKey: 'settings.field.timeoutMs', hintKey: 'settings.field.timeoutMsHint' },
          { key: 'warnTimeoutMs', kind: 'number', min: 0, step: 1000, zeroUnlimited: true, labelKey: 'settings.field.warnTimeoutMs', hintKey: 'settings.field.warnTimeoutMsHint' },
          { key: 'warnIntervalMs', kind: 'number', min: 0, step: 1000, zeroUnlimited: true, labelKey: 'settings.field.warnIntervalMs', hintKey: 'settings.field.warnIntervalMsHint' },
        ],
      },
      {
        key: 'runtime',
        titleKey: 'settings.group.runtime',
        hintKey: 'settings.group.runtimeHint',
        fields: [
          { key: 'includePartialMessages', kind: 'switch', labelKey: 'settings.field.includePartialMessages', hintKey: 'settings.field.includePartialMessagesHint' },
          { key: 'maxJobs', kind: 'number', min: 1, max: 1000, step: 1, labelKey: 'settings.field.maxJobs', hintKey: 'settings.field.maxJobsHint' },
          { key: 'eventLimit', kind: 'number', min: 1, max: 100000, step: 1, labelKey: 'settings.field.eventLimit', hintKey: 'settings.field.eventLimitHint' },
          { key: 'pollMs', kind: 'number', min: 200, max: 60000, step: 100, labelKey: 'settings.field.pollMs', hintKey: 'settings.field.pollMsHint' },
        ],
      },
    ]);

    /** 扁平字段清单，用于初始化表单草稿。 */
    const SETTINGS_FIELDS = SETTINGS_GROUPS.reduce((list, group) => list.concat(group.fields), []);
    // @AI-End Yr7Jc 20261203 Claude Code

    // @AI-Begin Zh8pR 20261113 DSH
    /** 简体中文文案（键集基准）。 */
    const zh = {
      'view.label': 'Claude Code',
      'header.checking': '检测中…',
      'header.idle': '空闲',
      'header.running': '运行中 · {count}',
      'header.missing': '未找到 Claude',
      'header.healthError': '状态检测失败',
      'action.detect': '重新探测',
      'action.cancel': '取消当前任务',
      'action.retry': '重试',
      'action.backToLatest': '回到最新',
      'action.copySession': '复制 session id',
      'label.duration': '耗时',
      'label.cost': '花费',
      'label.turns': '轮次',
      'label.model': '模型',
      'label.cwd': '工作目录',
      'label.permission': '权限模式',
      'label.permissionDenied': '已拒绝：{name}',
      'label.permissionAllowed': '已允许：{name}',
      'label.tools': '工具',
      'label.mcp': 'MCP',
      'label.session': '会话',
      'label.input': '输入',
      'label.thinking': '思考',
      'label.charCount': '{count} 字',
      'label.toolCount': '{count} 个',
      'label.mcpValue': '{errors} / {total} 异常',
      'label.failed': '失败',
      'label.none': '无',
      'label.unknown': '未知',
      'label.noResultText': '（没有返回文本）',
      'label.levelInfo': '提示',
      'label.levelWarn': '警告',
      'label.levelError': '错误',
      'label.stderr': 'stderr',
      'label.unknownEvent': '未识别的事件',
      'label.loading': '加载中…',
      'label.listTitle': '任务',
      'label.scopeSession': '本会话任务 · {scope}',
      'label.scopeUnbound': '未绑定会话',
      'label.listEmpty': '暂无任务',
      'label.eventCount': '{count} 条事件',
      'notice.eventReset': '事件过多，已重置',
      'notice.localTruncated': '本地已省略较早事件',
      'notice.copied': 'session id 已复制',
      'notice.copyFailed': '复制失败，请手动选择 session id',
      'notice.cancelled': '已取消当前任务',
      'notice.detected': '已重新探测 Claude：{detail}',
      'notice.detectedMissing': '未找到 Claude：{detail}',
      'error.title': '无法连接到插件后端',
      'error.http': '请求失败（HTTP {status}）',
      'error.network': '网络错误：{error}',
      'error.invalidResponse': '返回内容不是合法 JSON',
      'empty.title': '本会话还没有 Claude Code 任务',
      'empty.hint': '在对话里让 DSH 调用 `claude_cli` 即可，这里会实时显示它的思考、工具调用与输出',
      'empty.select': '在左侧选择一个任务查看事件流',
      'empty.noEvents': '这个任务还没有事件。',
      'event.init': '初始化',
      'event.toolResult': '工具结果',
      'event.result': '结果',
      'event.error': '错误',
      'event.status.starting': '启动中',
      'event.status.running': '运行中',
      'event.status.closing': '收尾中',
      'event.status.done': '已完成',
      'jobStatus.starting': '启动中',
      'jobStatus.running': '运行中',
      'jobStatus.completed': '已完成',
      'jobStatus.failed': '失败',
      'jobStatus.killed': '已取消',
      'jobStatus.timeout': '超时',
      // @AI-Begin Rk7pW 20261118 Claude Code
      'compact.cancel': '取消',
      'compact.turns': '{count} 轮',
      'compact.elapsed': '已运行 {duration}',
      'compact.jobs': '{count} 个任务',
      'compact.newEvents': '{count} 条新事件',
      'compact.diagnostics': '诊断 ({count})',
      'compact.activity.tool': '正在执行 {name}',
      'compact.activity.toolDetail': '正在执行 {name} · {detail}',
      'compact.activity.write': '正在写 {path}',
      'compact.activity.edit': '正在修改 {path}',
      'compact.activity.read': '正在读取 {path}',
      'compact.activity.thinking': '思考中…',
      'compact.activity.text': '正在输出…',
      'compact.activity.waiting': '等待中…',
      'compact.toolRunning': '运行中',
      'compact.toolDone': '完成',
      'compact.resultDone': '任务完成',
      'compact.resultFailed': '任务失败',
      'compact.copy': '复制',
      'compact.copied': '已复制',
      'compact.copyFailed': '复制失败',
      'compact.starting': '正在启动 Claude Code…',
      'compact.selectJob': '选择上方任务查看事件',
      'compact.thinkingCount': '思考 · {count} 字',
      // @AI-Begin Hx7mZ 20261118 Claude Code
      'page.openSidebar': '在右侧栏打开',
      // @AI-End Hx7mZ 20261118 Claude Code
      // @AI-End Rk7pW 20261118 Claude Code
      // @AI-Begin Zk6vN 20261118 Claude Code
      'cliVersion.title': '发现 Claude Code 新版本',
      'version.body': '当前 {current}，最新 {latest}。升级后新会话生效。',
      'version.copy': '复制升级命令',
      'version.copied': '已复制',
      'version.later': '稍后',
      'version.ignore': '不再提示此版本',
      'version.unknown': '未知',
      'version.badge': '有新版 {latest}',
      // @AI-End Zk6vN 20261118 Claude Code
      // @AI-Begin Pa7mQ 20261119 Claude Code
      'label.permissionAsk': '需要授权：{name}',
      'label.permissionExpired': '已超时：{name}',
      'perm.title': '需要授权',
      'perm.allow': '允许',
      'perm.deny': '拒绝',
      'perm.busy': '处理中…',
      'perm.remaining': '剩余 {time}',
      'perm.late': '已超时，将自动拒绝',
      'perm.input': '请求内容',
      'perm.reason': '原因',
      'perm.close': '关闭',
      'perm.job': '任务',
      // @AI-End Pa7mQ 20261119 Claude Code
      // @AI-Begin Tm4rK 20261119 Claude Code
      'term.thinking': '思考中 · {count} 字',
      'term.done': '已完成',
      'term.failed': '失败',
      'term.more': '展开全部',
      'term.less': '收起',
      'term.prompt': 'claude -p',
      // @AI-End Tm4rK 20261119 Claude Code
      // @AI-Begin Qz9Kd 20261203 Claude Code
      'settings.nav': 'Claude Code',
      'settings.title': 'Claude Code 设置',
      'settings.intro': '这些配置会写入当前 profile 的 cordis.patch.yml，并对之后启动的任务生效。',
      'settings.group.basic': '基础',
      'settings.group.basicHint': 'CLI 路径、默认模型与权限策略。',
      'settings.group.tools': '工具与提示',
      'settings.group.toolsHint': '工具白名单与追加给 Claude 的系统提示。',
      'settings.group.budget': '预算与超时',
      'settings.group.budgetHint': '限制单次任务的费用与最长运行时间；0 表示不限制。',
      'settings.group.runtime': '运行与保留',
      'settings.group.runtimeHint': '增量输出、内存任务数与面板轮询节奏。',
      'settings.field.claudePath': 'claude 可执行文件',
      'settings.field.claudePathHint': '留空自动探测（配置 → CLAUDE_CLI_PATH → PATH）。',
      'settings.field.claudePathPlaceholder': '留空自动探测',
      'settings.field.model': '默认模型',
      'settings.field.modelHint': '留空使用 Claude Code CLI 的默认模型。',
      'settings.field.effort': '思考强度',
      'settings.field.effortHint': '默认使用 CLI 默认值；提高强度会增加耗时与花费。',
      'settings.field.permissionMode': '权限模式',
      // @AI-Begin Pw8Rt 20261214 Claude Code
      'settings.field.permissionModeHint': '默认全部放行；需要审批时改用 acceptEdits 等模式。右侧栏面板的会话选择优先。',
      // @AI-End Pw8Rt 20261214 Claude Code
      'settings.field.permissionPrompts': '权限提示归属',
      'settings.field.permissionPromptsHint': 'none = 需要询问时自动拒绝；host = 交给宿主处理。',
      'settings.field.permissionRelay': '权限中继',
      'settings.field.permissionRelayHint': '开启后，需要审批的请求会暂停并等待面板或主任务批准。',
      'settings.field.allowedTools': '默认放行工具',
      'settings.field.allowedToolsHint': '一行一个工具名，例如 Bash、Read。',
      'settings.field.disallowedTools': '默认禁用工具',
      'settings.field.disallowedToolsHint': '一行一个工具名，优先于放行列表。',
      'settings.field.appendSystemPrompt': '追加系统提示',
      'settings.field.appendSystemPromptHint': '附加到每次任务的系统提示末尾，留空不追加。',
      'settings.field.maxBudgetUsd': '单次花费上限（美元）',
      'settings.field.maxBudgetUsdHint': '0 表示不限制；超过上限时任务会失败。',
      'settings.field.timeoutMs': '硬超时（毫秒）',
      'settings.field.timeoutMsHint': '0 表示不限制；超时后任务会被终止。',
      'settings.field.warnTimeoutMs': '偏久提醒阈值（毫秒）',
      'settings.field.warnTimeoutMsHint': '只影响面板提醒，不会终止任务。',
      'settings.field.warnIntervalMs': '偏久提醒间隔（毫秒）',
      'settings.field.warnIntervalMsHint': '重复提醒的间隔，避免频繁打扰。',
      'settings.field.includePartialMessages': 'token 级增量',
      'settings.field.includePartialMessagesHint': '开启后输出更实时，但事件数量更多。',
      'settings.field.maxJobs': '内存任务上限',
      'settings.field.maxJobsHint': '保留的已结束任务数，范围 1..1000。',
      'settings.field.eventLimit': '单任务事件上限',
      'settings.field.eventLimitHint': '环形缓冲容量，范围 1..100000。',
      'settings.field.pollMs': '面板轮询间隔（毫秒）',
      'settings.field.pollMsHint': '范围 200..60000；越小越实时，请求越频繁。',
      'settings.action.save': '保存',
      'settings.action.reset': '恢复默认',
      'settings.action.reload': '重新加载',
      'settings.state.loading': '加载中…',
      'settings.state.saved': '已保存',
      'settings.state.saving': '保存中…',
      'settings.state.failed': '保存失败：{error}',
      'settings.state.loadFailed': '加载失败：{error}',
      'settings.state.noSave': '当前 profile 不支持保存插件配置（缺少 configEditor），请手工编辑 cordis.patch.yml。',
      'settings.state.reloadHint': '插件会重新加载以生效。',
      'settings.option.default': '默认',
      'settings.option.unlimited': '不限制',
      'settings.mode.acceptEdits': 'acceptEdits 自动接受编辑',
      'settings.mode.auto': 'auto 自动',
      'settings.mode.bypassPermissions': 'bypassPermissions 全部放行',
      'settings.mode.manual': 'manual 全部询问',
      'settings.mode.dontAsk': 'dontAsk 不再询问',
      'settings.mode.plan': 'plan 只做计划',
      'settings.mode.none': 'none 自动拒绝',
      'settings.mode.host': 'host 交给宿主',
      'settings.mode.low': 'low',
      'settings.mode.medium': 'medium',
      'settings.mode.high': 'high',
      'settings.mode.xhigh': 'xhigh',
      'settings.mode.max': 'max',
      // @AI-End Qz9Kd 20261203 Claude Code
      // @AI-Begin Wd3Jt 20261214 Claude Code
      'permbar.label': '权限模式',
      'permbar.scope': '仅本会话之后新启动的任务生效。',
      'permbar.failed': '切换失败：{error}',
      'permbar.hint.acceptEdits': 'acceptEdits：自动接受文件编辑，其余工具仍询问。',
      'permbar.hint.auto': 'auto：Claude 官方 auto 审核，需要确认的操作在下方弹出审批卡。',
      'permbar.hint.bypassPermissions': 'bypassPermissions：全部放行，不产生审批。',
      'permbar.hint.manual': 'manual：每次工具调用都询问，在下方审批卡逐条批准。',
      'permbar.hint.dontAsk': 'dontAsk：不再询问，需要审批的操作直接拒绝。',
      'permbar.hint.plan': 'plan：只做计划与只读操作，不写文件。',
      // @AI-End Wd3Jt 20261214 Claude Code
      'version.title': '插件版本',
      'version.local': '本地版本',
      'version.latest': '最新版本',
      'version.upToDate': '已是最新',
      'version.hasUpdate': '有新版本',
      'version.noRelease': '暂无发布版本',
      'version.upgrade': '升级',
      'version.upgrading': '升级中…',
      'version.done': '升级完成',
      'version.failed': '升级失败',
      'version.checkFailed': '检查失败',
      'version.centerMissing': '版本中心未启用',
      'version.confirm': '确认升级 dsh-claude-cli 到最新版本？',
    };
    // @AI-End Zh8pR 20261113 DSH

    // @AI-Begin En4mT 20261113 DSH
    /** 英文文案：键集必须与 zh 完全一致。 */
    const en = {
      'view.label': 'Claude Code',
      'header.checking': 'Checking…',
      'header.idle': 'Idle',
      'header.running': 'Running · {count}',
      'header.missing': 'Claude not found',
      'header.healthError': 'Status check failed',
      'action.detect': 'Detect again',
      'action.cancel': 'Cancel current task',
      'action.retry': 'Retry',
      'action.backToLatest': 'Back to latest',
      'action.copySession': 'Copy session id',
      'label.duration': 'Duration',
      'label.cost': 'Cost',
      'label.turns': 'Turns',
      'label.model': 'Model',
      'label.cwd': 'Working directory',
      'label.permission': 'Permission',
      'label.permissionDenied': 'Denied: {name}',
      'label.permissionAllowed': 'Allowed: {name}',
      'label.tools': 'Tools',
      'label.mcp': 'MCP',
      'label.session': 'Session',
      'label.input': 'Input',
      'label.thinking': 'Thinking',
      'label.charCount': '{count} chars',
      'label.toolCount': '{count}',
      'label.mcpValue': '{errors} of {total} failed',
      'label.failed': 'Failed',
      'label.none': 'none',
      'label.unknown': 'unknown',
      'label.noResultText': '(no text returned)',
      'label.levelInfo': 'info',
      'label.levelWarn': 'warn',
      'label.levelError': 'error',
      'label.stderr': 'stderr',
      'label.unknownEvent': 'Unknown event',
      'label.loading': 'Loading…',
      'label.listTitle': 'Tasks',
      'label.scopeSession': 'This session · {scope}',
      'label.scopeUnbound': 'No session bound',
      'label.listEmpty': 'No tasks',
      'label.eventCount': '{count} events',
      'notice.eventReset': 'Too many events; view reset',
      'notice.localTruncated': 'Older events are trimmed locally',
      'notice.copied': 'Session id copied',
      'notice.copyFailed': 'Copy failed; select the session id manually',
      'notice.cancelled': 'Task cancelled',
      'notice.detected': 'Claude detected: {detail}',
      'notice.detectedMissing': 'Claude not found: {detail}',
      'error.title': 'Cannot reach the plugin backend',
      'error.http': 'Request failed (HTTP {status})',
      'error.network': 'Network error: {error}',
      'error.invalidResponse': 'Response is not valid JSON',
      'empty.title': 'No Claude Code task in this session yet',
      'empty.hint': 'Ask DSH in the conversation to call `claude_cli`; its thinking, tool calls and output will stream here.',
      'empty.select': 'Pick a task on the left to see its event stream',
      'empty.noEvents': 'No events for this task yet.',
      'event.init': 'Initialized',
      'event.toolResult': 'Tool result',
      'event.result': 'Result',
      'event.error': 'Error',
      'event.status.starting': 'Starting',
      'event.status.running': 'Running',
      'event.status.closing': 'Closing',
      'event.status.done': 'Done',
      'jobStatus.starting': 'Starting',
      'jobStatus.running': 'Running',
      'jobStatus.completed': 'Completed',
      'jobStatus.failed': 'Failed',
      'jobStatus.killed': 'Cancelled',
      'jobStatus.timeout': 'Timed out',
      // @AI-Begin Vb9sT 20261118 Claude Code
      'compact.cancel': 'Cancel',
      'compact.turns': '{count} turns',
      'compact.elapsed': '{duration} elapsed',
      'compact.jobs': '{count} tasks',
      'compact.newEvents': '{count} new events',
      'compact.diagnostics': 'Diagnostics ({count})',
      'compact.activity.tool': 'Running {name}',
      'compact.activity.toolDetail': 'Running {name} · {detail}',
      'compact.activity.write': 'Writing {path}',
      'compact.activity.edit': 'Editing {path}',
      'compact.activity.read': 'Reading {path}',
      'compact.activity.thinking': 'Thinking…',
      'compact.activity.text': 'Writing output…',
      'compact.activity.waiting': 'Waiting…',
      'compact.toolRunning': 'Running',
      'compact.toolDone': 'Done',
      'compact.resultDone': 'Task completed',
      'compact.resultFailed': 'Task failed',
      'compact.copy': 'Copy',
      'compact.copied': 'Copied',
      'compact.copyFailed': 'Copy failed',
      'compact.starting': 'Starting Claude Code…',
      'compact.selectJob': 'Pick a task above to see its events',
      'compact.thinkingCount': 'Thinking · {count} chars',
      // @AI-Begin Jc2vP 20261118 Claude Code
      'page.openSidebar': 'Open in sidebar',
      // @AI-End Jc2vP 20261118 Claude Code
      // @AI-End Vb9sT 20261118 Claude Code
      // @AI-Begin En8wQ 20261118 Claude Code
      'cliVersion.title': 'New Claude Code version available',
      'version.body': 'Current {current}, latest {latest}. The update takes effect in new sessions.',
      'version.copy': 'Copy update command',
      'version.copied': 'Copied',
      'version.later': 'Later',
      'version.ignore': 'Do not remind me for this version',
      'version.unknown': 'unknown',
      'version.badge': 'v{latest} available',
      // @AI-End En8wQ 20261118 Claude Code
      // @AI-Begin Pe3nR 20261119 Claude Code
      'label.permissionAsk': 'Permission required: {name}',
      'label.permissionExpired': 'Timed out: {name}',
      'perm.title': 'Permission required',
      'perm.allow': 'Allow',
      'perm.deny': 'Deny',
      'perm.busy': 'Working…',
      'perm.remaining': '{time} left',
      'perm.late': 'Timed out; will be denied automatically',
      'perm.input': 'Request',
      'perm.reason': 'Reason',
      'perm.close': 'Close',
      'perm.job': 'Task',
      // @AI-End Pe3nR 20261119 Claude Code
      // @AI-Begin Tn8wQ 20261119 Claude Code
      'term.thinking': 'Thinking · {count} chars',
      'term.done': 'Done',
      'term.failed': 'Failed',
      'term.more': 'Show all',
      'term.less': 'Collapse',
      'term.prompt': 'claude -p',
      // @AI-End Tn8wQ 20261119 Claude Code
      // @AI-Begin Wm2Fa 20261203 Claude Code
      'settings.nav': 'Claude Code',
      'settings.title': 'Claude Code settings',
      'settings.intro': 'These settings are written to the current profile cordis.patch.yml and apply to tasks started afterwards.',
      'settings.group.basic': 'Basics',
      'settings.group.basicHint': 'CLI path, default model and permission policy.',
      'settings.group.tools': 'Tools and prompt',
      'settings.group.toolsHint': 'Tool allow/deny lists and an extra system prompt for Claude.',
      'settings.group.budget': 'Budget and timeouts',
      'settings.group.budgetHint': 'Cap the cost and runtime of a single task; 0 means unlimited.',
      'settings.group.runtime': 'Runtime and retention',
      'settings.group.runtimeHint': 'Partial output, in-memory job count and panel polling cadence.',
      'settings.field.claudePath': 'claude executable',
      'settings.field.claudePathHint': 'Leave empty to auto-detect (config → CLAUDE_CLI_PATH → PATH).',
      'settings.field.claudePathPlaceholder': 'Auto-detect when empty',
      'settings.field.model': 'Default model',
      'settings.field.modelHint': 'Leave empty to use the Claude Code CLI default.',
      'settings.field.effort': 'Effort',
      'settings.field.effortHint': 'Uses the CLI default unless set; higher effort costs more time and money.',
      'settings.field.permissionMode': 'Permission mode',
      // @AI-Begin Qy9Sv 20261214 Claude Code
      'settings.field.permissionModeHint': 'Defaults to allow-all; switch to acceptEdits and similar modes when approval is needed. The sidebar panel\'s per-session choice takes precedence.',
      // @AI-End Qy9Sv 20261214 Claude Code
      'settings.field.permissionPrompts': 'Permission prompt owner',
      'settings.field.permissionPromptsHint': 'none = auto-deny when a prompt is needed; host = let the host decide.',
      'settings.field.permissionRelay': 'Permission relay',
      'settings.field.permissionRelayHint': 'When enabled, approval requests pause until the panel or main task approves.',
      'settings.field.allowedTools': 'Allowed tools',
      'settings.field.allowedToolsHint': 'One tool name per line, for example Bash or Read.',
      'settings.field.disallowedTools': 'Disallowed tools',
      'settings.field.disallowedToolsHint': 'One tool name per line; takes precedence over the allow list.',
      'settings.field.appendSystemPrompt': 'Appended system prompt',
      'settings.field.appendSystemPromptHint': 'Appended to every task system prompt; leave empty to skip.',
      'settings.field.maxBudgetUsd': 'Budget per task (USD)',
      'settings.field.maxBudgetUsdHint': '0 means unlimited; the task fails when the cap is exceeded.',
      'settings.field.timeoutMs': 'Hard timeout (ms)',
      'settings.field.timeoutMsHint': '0 means unlimited; the task is terminated when it times out.',
      'settings.field.warnTimeoutMs': 'Slow-task warning threshold (ms)',
      'settings.field.warnTimeoutMsHint': 'Only affects panel warnings; the task is not terminated.',
      'settings.field.warnIntervalMs': 'Slow-task warning interval (ms)',
      'settings.field.warnIntervalMsHint': 'How often the warning repeats.',
      'settings.field.includePartialMessages': 'Partial token stream',
      'settings.field.includePartialMessagesHint': 'More real-time output, but many more events.',
      'settings.field.maxJobs': 'Retained jobs',
      'settings.field.maxJobsHint': 'Number of finished jobs kept in memory, 1..1000.',
      'settings.field.eventLimit': 'Events per task',
      'settings.field.eventLimitHint': 'Ring buffer capacity, 1..100000.',
      'settings.field.pollMs': 'Panel poll interval (ms)',
      'settings.field.pollMsHint': '200..60000; smaller is more real-time but polls more often.',
      'settings.action.save': 'Save',
      'settings.action.reset': 'Restore defaults',
      'settings.action.reload': 'Reload',
      'settings.state.loading': 'Loading…',
      'settings.state.saved': 'Saved',
      'settings.state.saving': 'Saving…',
      'settings.state.failed': 'Save failed: {error}',
      'settings.state.loadFailed': 'Load failed: {error}',
      'settings.state.noSave': 'This profile cannot save plugin config (configEditor is missing); edit cordis.patch.yml manually.',
      'settings.state.reloadHint': 'The plugin will reload for the change to take effect.',
      'settings.option.default': 'Default',
      'settings.option.unlimited': 'Unlimited',
      'settings.mode.acceptEdits': 'acceptEdits Auto-accept edits',
      'settings.mode.auto': 'auto Automatic',
      'settings.mode.bypassPermissions': 'bypassPermissions Allow everything',
      'settings.mode.manual': 'manual Ask every time',
      'settings.mode.dontAsk': 'dontAsk Do not ask again',
      'settings.mode.plan': 'plan Plan only',
      'settings.mode.none': 'none Auto-deny',
      'settings.mode.host': 'host Host decides',
      'settings.mode.low': 'low',
      'settings.mode.medium': 'medium',
      'settings.mode.high': 'high',
      'settings.mode.xhigh': 'xhigh',
      'settings.mode.max': 'max',
      // @AI-End Wm2Fa 20261203 Claude Code
      // @AI-Begin Xe9Kv 20261214 Claude Code
      'permbar.label': 'Permission mode',
      'permbar.scope': 'Applies only to tasks started later in this session.',
      'permbar.failed': 'Switch failed: {error}',
      'permbar.hint.acceptEdits': 'acceptEdits: auto-accept edits, other tools still ask.',
      'permbar.hint.auto': 'auto: official auto review; operations needing confirmation appear in the dock below.',
      'permbar.hint.bypassPermissions': 'bypassPermissions: allow everything, no approval.',
      'permbar.hint.manual': 'manual: ask on every tool call, approve one by one in the dock below.',
      'permbar.hint.dontAsk': 'dontAsk: never ask, deny what would need approval.',
      'permbar.hint.plan': 'plan: plan and read-only work, no file writes.',
      // @AI-End Xe9Kv 20261214 Claude Code
      'version.title': 'Plugin version',
      'version.local': 'Local version',
      'version.latest': 'Latest version',
      'version.upToDate': 'Up to date',
      'version.hasUpdate': 'Update available',
      'version.noRelease': 'No release yet',
      'version.upgrade': 'Upgrade',
      'version.upgrading': 'Upgrading…',
      'version.done': 'Upgrade complete',
      'version.failed': 'Upgrade failed',
      'version.checkFailed': 'Check failed',
      'version.centerMissing': 'Version center is not enabled',
      'version.confirm': 'Upgrade dsh-claude-cli to the latest version?',
    };
    // @AI-End En4mT 20261113 DSH

    // @AI-Begin Tt6xL 20261113 DSH
    /** 由 {@link apply} 绑定的翻译函数。 */
    let boundTranslate = null;

    /**
     * 通过插件命名空间翻译；未绑定时回退 zh，缺键回显键名。
     * @param key - 字典键。
     * @param params - 插值参数。
     * @returns 本地化文案。
     */
    function t(key, params) {
      if (boundTranslate !== null) return params === undefined ? boundTranslate(key) : boundTranslate(key, params);
      const template = zh[key] ?? key;
      if (params === undefined) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])));
    }
    // @AI-End Tt6xL 20261113 DSH

    // @AI-Begin Kt4mR 20261113 DSH
    /**
     * 面板样式：跟随 DSH 宿主主题（极简主义，契约 §6）。
     *
     * 颜色与字体全部经本地 token 间接消费宿主变量（`--dsw-alias-*`、`--dsh-font-family-*`）；
     * 宿主未提供 token 时回落到原浅色色板，保证脱离 DSH 主题也能读。几何约束不变：
     * 1px 分隔线、圆角 ≤8px、字重只有 400/600、正文 ≥12px、图标 1.5px 线宽；
     * 无渐变、无硬阴影、无粗描边；强调色只给当前选中项与主操作。
     */
    const CSS_TEXT = `
/* @AI-Begin Fk7Sk 20261203 Claude Code */
.cc-root,.cc-cfg{--cc-bg:var(--dsw-alias-bg-base,#FFFFFF);--cc-card-bg:var(--dsw-alias-bg-layer-1,#FFFFFF);--cc-surface:var(--dsw-alias-bg-skeleton,#F7F7F5);--cc-hover:var(--dsw-alias-interactive-bg-hover,#F7F7F5);--cc-border:var(--dsw-alias-border-l2,#EAEAEA);--cc-text:var(--dsw-alias-label-primary,#111111);--cc-text-2:var(--dsw-alias-label-secondary,#6B6B6B);--cc-accent:var(--dsw-alias-brand-primary,#1A6EFF);--cc-danger:var(--dsw-alias-state-error-primary,#B42318);--cc-font:var(--dsh-font-family-text,var(--dsh-font-family-text-default,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif));--cc-mono:var(--dsh-font-family-code,var(--dsh-font-family-code-default,ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace));color-scheme:light dark;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--cc-bg);color:var(--cc-text);font-family:var(--cc-font);font-size:13px;line-height:1.6;-webkit-font-smoothing:antialiased;overflow:hidden}
/* @AI-End Fk7Sk 20261203 Claude Code */
.cc-head{display:flex;align-items:center;justify-content:space-between;gap:24px;flex:0 0 56px;box-sizing:border-box;height:56px;padding:0 24px;border-bottom:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-headMain{display:flex;align-items:center;gap:12px;min-width:0}
.cc-title{margin:0;font-size:16px;font-weight:600;line-height:1.4;letter-spacing:-.01em;white-space:nowrap}
.cc-pill{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;padding:2px 8px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-size:12px;line-height:1.6;white-space:nowrap}
.cc-dot{display:inline-block;flex:0 0 auto;width:6px;height:6px;border-radius:3px;background:var(--cc-text-2)}
.cc-dot--on{background:var(--cc-text)}
.cc-dot--err{background:var(--cc-danger)}
.cc-headMeta{min-width:0;overflow:hidden;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-headMeta--err{color:var(--cc-danger)}
.cc-headActions{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.cc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;height:32px;padding:0 12px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-family:inherit;font-size:13px;font-weight:400;line-height:1;cursor:pointer;transition:opacity 180ms ease-out}
.cc-btn:hover:not(:disabled){opacity:.72}
.cc-btn:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-btn:disabled{opacity:.4;cursor:default}
.cc-btn--accent{border-color:var(--cc-accent);color:var(--cc-accent)}
.cc-btn svg{display:block}
.cc-body{display:flex;flex:1 1 auto;min-height:0}
.cc-jobs{display:flex;flex-direction:column;flex:0 0 280px;box-sizing:border-box;width:280px;min-width:0;border-right:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-jobsHead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex:0 0 auto;padding:12px 16px 4px;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-jobsTitle{color:var(--cc-text);font-size:12px;font-weight:600;line-height:1.6}
.cc-jobsScope{flex:0 0 auto;margin:0;padding:0 16px 8px;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-jobsList{flex:1 1 auto;min-height:0;overflow:auto;margin:0;padding:0 8px 16px;list-style:none}
.cc-job{display:block;box-sizing:border-box;width:100%;margin:0 0 4px;padding:8px 12px;border:1px solid transparent;border-radius:8px;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer;transition:opacity 180ms ease-out}
.cc-job:hover{background:var(--cc-hover)}
.cc-job:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-job--on{border-color:var(--cc-accent);background:var(--cc-surface)}
.cc-jobTop{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.cc-jobLabel{display:-webkit-box;min-width:0;overflow:hidden;color:var(--cc-text);font-size:13px;line-height:1.5;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.cc-job--on .cc-jobLabel{font-weight:600}
.cc-jobStatus{flex:0 0 auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
.cc-jobStatus--bad{color:var(--cc-danger)}
.cc-jobMeta{display:block;margin-top:2px;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-streamWrap{position:relative;display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0}
.cc-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;flex:0 0 40px;box-sizing:border-box;height:40px;padding:0 24px;border-bottom:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-toolbarMain{display:flex;align-items:center;gap:8px;min-width:0}
.cc-toolbarText{min-width:0;overflow:hidden;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-session{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%}
.cc-code{min-width:0;overflow:hidden;color:var(--cc-text);font-family:var(--cc-mono);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-iconBtn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;flex:0 0 auto;width:24px;height:24px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--cc-text-2);cursor:pointer}
.cc-iconBtn:hover{background:var(--cc-hover);color:var(--cc-text)}
.cc-iconBtn:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-toolbarMeta{flex:0 0 auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
.cc-banner{flex:0 0 auto;padding:8px 24px 0}
.cc-notice{display:flex;align-items:center;gap:8px;margin:0;padding:8px 12px;border-left:1px solid var(--cc-border);color:var(--cc-text-2);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.cc-notice--error{color:var(--cc-danger)}
.cc-error{margin:0;padding:8px 12px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-surface);color:var(--cc-text);font-size:12px;line-height:1.6}
.cc-errorText{margin:4px 0 0;color:var(--cc-text);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.cc-errorActions{margin:8px 0 0}
.cc-stream{flex:1 1 auto;min-height:0;overflow:auto;padding:24px}
.cc-streamInner{max-width:880px;margin:0 auto}
.cc-ev{margin:0 0 12px}
.cc-ev:last-child{margin-bottom:0}
.cc-statusLine{display:flex;align-items:center;gap:8px;padding-left:8px;border-left:1px solid var(--cc-border);color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-statusDetail{min-width:0;color:var(--cc-text-2);overflow-wrap:anywhere}
.cc-text{margin:0 0 16px;color:var(--cc-text);font-size:14px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
/* @AI-Begin Ln2vC 20261119 DSH */
.cc-line{display:flex;align-items:flex-start;gap:8px;color:var(--cc-text-2);font-size:12px;line-height:1.6}
/* @AI-End Ln2vC 20261119 DSH */
.cc-lineTag{flex:0 0 auto;color:var(--cc-text-2);font-weight:600;white-space:nowrap}
.cc-lineTag--warn{color:var(--cc-text)}
.cc-lineTag--error{color:var(--cc-danger)}
.cc-lineText{min-width:0;color:var(--cc-text);white-space:pre-wrap;overflow-wrap:anywhere}
.cc-card{border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-card-bg)}
.cc-card--surface{border-color:var(--cc-border);background:var(--cc-surface)}
.cc-card--fail{border-color:var(--cc-border)}
.cc-cardHead{display:flex;align-items:baseline;gap:8px;box-sizing:border-box;width:100%;padding:8px 12px;border:0;border-radius:8px;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer}
.cc-cardHead:hover{background:var(--cc-hover)}
.cc-cardHead:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:-2px}
.cc-cardHead--static{cursor:default}
.cc-cardHead--static:hover{background:transparent}
.cc-cardTitle{flex:0 0 auto;color:var(--cc-text);font-size:13px;font-weight:600;line-height:1.6}
.cc-cardTitle--mono{font-family:var(--cc-mono)}
.cc-cardTitle--fail{color:var(--cc-danger)}
.cc-cardMeta{min-width:0;overflow:hidden;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-cardMeta--grow{flex:1 1 auto}
.cc-cardMeta--block{display:block;margin:8px 0 0;white-space:normal;overflow:visible}
.cc-cardBody{padding:0 12px 12px}
.cc-pre{margin:8px 0 0;padding:12px;border-radius:6px;background:var(--cc-surface);color:var(--cc-text);font-family:var(--cc-mono);font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto}
.cc-fieldLabel{margin:8px 0 0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-kvGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 24px;margin:8px 0 0}
.cc-kv{min-width:0}
.cc-kvKey{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-kvValue{margin:0;color:var(--cc-text);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.cc-tagFail{flex:0 0 auto;color:var(--cc-danger);font-size:12px;font-weight:600;line-height:1.6}
.cc-nested{margin:12px 0 0}
.cc-time{flex:0 0 auto;margin-left:auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
.cc-empty{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:48px 0 0}
.cc-emptyTitle{margin:0;color:var(--cc-text);font-size:14px;font-weight:600;line-height:1.6}
.cc-emptyHint{margin:0;color:var(--cc-text-2);font-size:13px;line-height:1.6}
.cc-errorState{display:flex;flex-direction:column;align-items:flex-start;gap:8px;max-width:560px;padding:48px 24px}
.cc-errorStateTitle{margin:0;color:var(--cc-danger);font-size:14px;font-weight:600;line-height:1.6}
.cc-errorStateText{margin:0;color:var(--cc-text);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.cc-toLatest{position:absolute;right:24px;bottom:16px;display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;height:32px;padding:0 12px;border:1px solid var(--cc-accent);border-radius:8px;background:var(--cc-bg);color:var(--cc-accent);font-family:inherit;font-size:12px;line-height:1;cursor:pointer;transition:opacity 180ms ease-out}
.cc-toLatest:hover{opacity:.72}
.cc-toLatest:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
/* @AI-Begin Bn4rV 20261118 Claude Code */
.cc-side{height:100%;min-height:0;overflow:hidden}
.cc-sideStatus{display:flex;align-items:center;gap:8px;flex:0 0 40px;box-sizing:border-box;height:40px;padding:0 12px;border-bottom:1px solid var(--cc-border);background:var(--cc-bg);overflow:hidden}
.cc-sideStatusText{min-width:0;overflow:hidden;color:var(--cc-text);font-size:13px;font-weight:600;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-sideStatusMeta{flex:0 0 auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
.cc-sideCancel{flex:0 0 auto;margin-left:auto;box-sizing:border-box;height:24px;padding:0 8px;border:1px solid var(--cc-border);border-radius:6px;background:var(--cc-bg);color:var(--cc-text-2);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-sideCancel:hover:not(:disabled){color:var(--cc-text);opacity:.72}
.cc-sideCancel:disabled{opacity:.4;cursor:default}
.cc-activity{display:flex;align-items:center;gap:8px;flex:0 0 auto;padding:8px 12px;border-bottom:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-activityDot{flex:0 0 auto;width:6px;height:6px;border-radius:3px;background:var(--cc-text)}
.cc-activityDot--pulse{animation:cc-pulse 1.2s ease-in-out infinite}
.cc-activityText{min-width:0;overflow:hidden;color:var(--cc-text);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
@keyframes cc-pulse{0%,100%{opacity:1}50%{opacity:.25}}
.cc-chips{display:flex;gap:8px;flex:0 0 auto;padding:8px 12px;overflow-x:auto;border-bottom:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-chip{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;max-width:140px;box-sizing:border-box;height:28px;padding:0 10px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-chip:hover{background:var(--cc-hover)}
.cc-chip:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-chip--on{border-color:var(--cc-accent);color:var(--cc-accent)}
.cc-chipDot{flex:0 0 auto;width:6px;height:6px;border-radius:3px;background:var(--cc-text-2)}
.cc-chipDot--on{background:var(--cc-text)}
.cc-chipLabel{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cc-sideView{position:relative;display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0}
.cc-sideScroll{flex:1 1 auto;min-width:0;min-height:0;overflow:auto;padding:12px}
.cc-sideInner{min-width:0}
.cc-side .cc-text{margin:0 0 12px;font-size:13px;line-height:1.7}
.cc-step .cc-cardHead{align-items:center;gap:6px;padding:8px 10px}
.cc-stepDot{flex:0 0 auto;width:6px;height:6px;border-radius:3px;background:var(--cc-text-2)}
.cc-stepDot--run{background:var(--cc-accent);animation:cc-pulse 1.2s ease-in-out infinite}
.cc-stepDot--ok{background:var(--cc-text)}
.cc-stepDot--bad{background:var(--cc-danger)}
.cc-stepName{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px}
.cc-stepSummary{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px}
.cc-stepMeta{flex:0 0 auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
/* @AI-Begin Zt3qY 20261118 Claude Code */
.cc-stepPre{max-height:280px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
/* @AI-End Zt3qY 20261118 Claude Code */
.cc-stepPre--fail{color:var(--cc-danger)}
.cc-result .cc-cardHead{align-items:baseline;gap:8px}
.cc-resultTitle{flex:0 0 auto;color:var(--cc-text);font-size:13px;font-weight:600;line-height:1.6}
.cc-result--fail .cc-resultTitle{color:var(--cc-danger)}
.cc-resultMeta{min-width:0;overflow:hidden;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;text-overflow:ellipsis}
.cc-resultCopy{flex:0 0 auto;margin-left:auto;box-sizing:border-box;height:24px;padding:0 8px;border:1px solid var(--cc-border);border-radius:6px;background:var(--cc-bg);color:var(--cc-text-2);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-resultCopy:hover:not(:disabled){color:var(--cc-text);opacity:.72}
.cc-resultCopy:disabled{opacity:.4;cursor:default}
.cc-resultBody{padding:0 12px 12px}
.cc-resultText{margin:0;max-height:360px;overflow:auto;color:var(--cc-text);font-size:13px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
.cc-diag{margin-top:8px;padding-top:8px;border-top:1px solid var(--cc-border)}
.cc-diagHead{display:inline-flex;align-items:center;gap:6px;padding:4px 0;border:0;background:transparent;color:var(--cc-text-2);font-family:inherit;font-size:12px;line-height:1.6;cursor:pointer}
.cc-diagHead:hover{color:var(--cc-text)}
.cc-diagHead:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-diagBody{margin-top:4px}
.cc-perm{padding:6px 8px;border:1px solid var(--cc-border);border-radius:8px}
.cc-miniStatus{color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-sideEmpty{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:24px 4px}
.cc-sideNote{margin:0 0 8px;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-sideNote--err{color:var(--cc-danger)}
.cc-sideError{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:16px 12px}
/* @AI-Begin Gh5vN 20261118 Claude Code */
.cc-result--page .cc-time{margin-left:0}
/* @AI-End Gh5vN 20261118 Claude Code */
.cc-sideToLatest{position:absolute;right:12px;bottom:12px;display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;height:28px;padding:0 10px;border:1px solid var(--cc-accent);border-radius:8px;background:var(--cc-bg);color:var(--cc-accent);font-family:inherit;font-size:12px;line-height:1;cursor:pointer;transition:opacity 180ms ease-out}
.cc-sideToLatest:hover{opacity:.72}
.cc-sideToLatest:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
/* @AI-End Bn4rV 20261118 Claude Code */
/* @AI-Begin Cq5tY 20261118 Claude Code */
:root{--cc-scrim:rgba(17,17,17,0.32)}
.cc-modal{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px;background:var(--cc-scrim,rgba(17,17,17,0.32));animation:cc-modalFade 180ms ease-out}
.cc-modalCard{box-sizing:border-box;width:100%;max-width:360px;padding:16px 24px;border:1px solid var(--cc-border,#EAEAEA);border-radius:8px;background:var(--cc-card-bg,#FFFFFF);color:var(--cc-text,#111111);font-family:var(--cc-font);animation:cc-modalFade 180ms ease-out}
.cc-modalTitle{margin:0 0 8px;font-size:14px;font-weight:600;line-height:1.6}
.cc-modalBody{margin:0 0 16px;color:var(--cc-text-2,#6B6B6B);font-size:13px;line-height:1.6}
.cc-modalCmd{margin:0 0 16px;padding:8px;border:1px solid var(--cc-border,#EAEAEA);border-radius:8px;background:var(--cc-surface,#F7F7F5);color:var(--cc-text,#111111);font-family:var(--cc-mono);font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.cc-modalActions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.cc-versionBadge{height:24px;padding:0 8px;font-size:12px}
@keyframes cc-modalFade{from{opacity:0}to{opacity:1}}
/* @AI-End Cq5tY 20261118 Claude Code */
/* @AI-Begin Pc9sT 20261119 Claude Code */
.cc-permTop{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.cc-permCard{box-sizing:border-box;width:100%;max-width:360px;padding:16px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-card-bg);color:var(--cc-text);font-family:var(--cc-font);z-index:2147483000;animation:cc-modalFade 180ms ease-out}
.cc-permHead{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-permJob{margin:8px 0 0;color:var(--cc-text);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.cc-permTool{margin:8px 0 0;color:var(--cc-text);font-family:var(--cc-mono);font-size:14px;font-weight:600;line-height:1.6;overflow-wrap:anywhere}
.cc-permInput{margin:8px 0 0;padding:8px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-surface);color:var(--cc-text);font-family:var(--cc-mono);font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto}
.cc-permReason{margin:8px 0 0;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.cc-permTimer{margin:8px 0 0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-permTimer--late{color:var(--cc-danger)}
.cc-permError{margin:8px 0 0;color:var(--cc-danger);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.cc-permFoot{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid var(--cc-border)}
.cc-permBtn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:24px;padding:0 8px;border:1px solid var(--cc-border);border-radius:8px;background:transparent;color:var(--cc-text);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-permBtn--allow{border-color:var(--cc-accent);color:var(--cc-accent)}
.cc-permBtn--deny{border-color:var(--cc-border);color:var(--cc-danger)}
.cc-permBtn--accent{background:var(--cc-accent);border-color:var(--cc-accent);color:var(--cc-bg)}
.cc-permBtn:hover:not(:disabled){opacity:.72}
.cc-permBtn:disabled{opacity:.5;cursor:default}
.cc-permInline{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0 0}
.cc-permInlineText{min-width:0;color:var(--cc-text-2);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
/* @AI-End Pc9sT 20261119 Claude Code */
/* @AI-Begin Tq3vL 20261119 Claude Code */
.cc-panel{border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-card-bg)}
.cc-panel--surface{border-color:var(--cc-border);background:var(--cc-surface)}
.cc-termRow{display:flex;align-items:flex-start;gap:8px;padding:2px 0;font-family:var(--cc-mono);font-size:12px;line-height:1.65}
.cc-termGlyph{flex:0 0 12px;width:12px;color:var(--cc-text-2);text-align:center;user-select:none}
.cc-termGlyph--ok{color:var(--cc-accent)}
.cc-termGlyph--bad{color:var(--cc-danger)}
.cc-termGlyph--warn{color:var(--cc-text)}
.cc-termGlyph--dim{color:var(--cc-text-2)}
.cc-termBody{flex:1 1 auto;min-width:0}
.cc-termText{color:var(--cc-text);white-space:pre-wrap;overflow-wrap:anywhere}
.cc-termHead{display:flex;align-items:baseline;gap:6px;width:100%;min-width:0;padding:0;border:0;background:transparent;color:var(--cc-text);font-family:inherit;font-size:12px;line-height:1.65;text-align:left;cursor:pointer}
.cc-termHead:hover .cc-termName{color:var(--cc-accent)}
.cc-termName{font-weight:600;white-space:nowrap}
.cc-termArgs{color:var(--cc-text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cc-termMeta{margin-left:auto;color:var(--cc-text-2);font-size:12px;white-space:nowrap}
.cc-termSub{display:flex;gap:6px;margin:2px 0 2px 20px;padding-left:6px;border-left:1px solid var(--cc-border);color:var(--cc-text-2)}
/* @AI-Begin Rn4sB 20261119 DSH */
.cc-termSub--in{margin-left:0}
.cc-termLine{display:flex;align-items:baseline;flex-wrap:wrap;gap:0 6px;min-width:0}
/* @AI-End Rn4sB 20261119 DSH */
.cc-termOut{margin:0;max-height:260px;overflow:auto;color:var(--cc-text);font-family:inherit;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.cc-termOut--bad{color:var(--cc-danger)}
.cc-termResultTitle{font-weight:600;color:var(--cc-text);white-space:nowrap}
.cc-termMore{margin-top:4px;height:22px;padding:0 6px;border:1px solid var(--cc-border);border-radius:8px;background:transparent;color:var(--cc-text-2);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-termMore:hover{opacity:.72}
/* @AI-Begin Cq8gX 20261119 DSH */
.cc-termCopy{margin-left:auto;height:22px;padding:0 6px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--cc-text-2);font-family:var(--cc-mono);font-size:12px;line-height:1;cursor:pointer}
.cc-termCopy:hover{color:var(--cc-text);border-color:var(--cc-border)}
/* @AI-Begin Dm6sV 20261119 DSH */
.cc-permDock{flex:0 0 auto;border-top:1px solid var(--cc-border);background:var(--cc-bg);padding:12px 16px;max-height:60%;overflow:auto}
.cc-permCard--dock{max-width:none;border:0;border-radius:0;padding:0;background:transparent}
/* @AI-Begin Yf5Lw 20261214 Claude Code */
.cc-permbar{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:8px 16px;border-top:1px solid var(--cc-border);background:var(--cc-bg)}
.cc-permbarText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.cc-permbarLabel{color:var(--cc-text);font-size:12px;line-height:1.6}
.cc-permbarHint{color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-permbarHint--err{color:var(--cc-danger)}
/* @AI-Begin Rs5tK 20261214 Claude Code */
.cc-permbar .cc-permbarSelect{flex:0 0 auto;width:auto;min-width:148px;height:28px;font-size:12px}
/* @AI-End Rs5tK 20261214 Claude Code */
/* @AI-End Yf5Lw 20261214 Claude Code */
/* @AI-End Dm6sV 20261119 DSH */
/* @AI-Begin Gl2Tl 20261203 Claude Code */
/* @AI-Begin Hq7Wp 20261217 Claude Code */
.cc-cfg{display:flex;flex-direction:column;gap:24px;box-sizing:border-box;max-width:880px;padding:24px;background:var(--cc-bg);color:var(--cc-text);font-family:var(--cc-font);font-size:13px;line-height:1.6;overflow-y:auto;overflow-x:hidden;min-height:0}
/* @AI-End Hq7Wp 20261217 Claude Code */
.cc-cfgHead{display:flex;flex-direction:column;gap:4px}
.cc-cfgTitle{margin:0;color:var(--cc-text);font-size:16px;font-weight:600;line-height:1.4}
.cc-cfgIntro{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-cfgGroup{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-card-bg)}
.cc-cfgGroupTitle{margin:0;color:var(--cc-text);font-size:13px;font-weight:600;line-height:1.4}
.cc-cfgGroupHint{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-cfgRows{display:flex;flex-direction:column;gap:12px}
.cc-cfgRow{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:16px;align-items:start}
.cc-cfgRowHead{display:flex;flex-direction:column;gap:4px;min-width:0}
.cc-cfgLabel{color:var(--cc-text);font-size:12px;font-weight:600;line-height:1.6}
.cc-cfgFieldHint{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-cfgControl{display:flex;align-items:center;gap:8px;min-width:0}
.cc-cfgInput,.cc-cfgSelect,.cc-cfgTextarea{box-sizing:border-box;width:100%;padding:0 8px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-family:inherit;font-size:13px;line-height:1.6}
.cc-cfgInput,.cc-cfgSelect{height:32px}
.cc-cfgTextarea{min-height:88px;padding:8px;font-family:var(--cc-mono);font-size:12px;line-height:1.6;resize:vertical}
.cc-cfgInput:focus-visible,.cc-cfgSelect:focus-visible,.cc-cfgTextarea:focus-visible,.cc-cfgSwitch:focus-visible,.cc-cfgBtn:focus-visible,.cc-cfgRetry:focus-visible{outline:1px solid var(--cc-text-2);outline-offset:2px}
.cc-cfgSwitch{position:relative;flex:0 0 auto;box-sizing:border-box;width:36px;height:20px;padding:0;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-surface);cursor:pointer}
.cc-cfgSwitch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:6px;background:var(--cc-text-2);transition:transform 180ms ease-out,background 180ms ease-out}
.cc-cfgSwitch--on{border-color:var(--cc-accent);background:var(--cc-bg)}
.cc-cfgSwitch--on::after{transform:translateX(16px);background:var(--cc-accent)}
.cc-cfgSwitch:disabled{opacity:.5;cursor:not-allowed}
.cc-cfgUnit{flex:0 0 auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;white-space:nowrap}
/* @AI-Begin Fr9Kd 20261217 Claude Code */
.cc-cfgActions{display:flex;align-items:center;gap:8px;padding-top:12px;border-top:1px solid var(--cc-border);position:sticky;bottom:0;z-index:1;background:var(--cc-bg)}
/* @AI-End Fr9Kd 20261217 Claude Code */
.cc-cfgBtn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:32px;padding:0 12px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-family:inherit;font-size:13px;font-weight:400;line-height:1;cursor:pointer}
.cc-cfgBtn:hover:not(:disabled){background:var(--cc-hover)}
.cc-cfgBtn:disabled{opacity:.5;cursor:not-allowed}
.cc-cfgBtn--primary{border-color:var(--cc-accent);color:var(--cc-accent)}
.cc-cfgStatus{margin-left:auto;color:var(--cc-text-2);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.cc-cfgNotice{display:flex;align-items:center;gap:8px;margin:0;padding:8px 12px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-surface);color:var(--cc-text-2);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.cc-cfgNotice--error{color:var(--cc-danger)}
.cc-cfgRetry{flex:0 0 auto;margin-left:auto;height:24px;padding:0 8px;border:1px solid var(--cc-border);border-radius:8px;background:var(--cc-bg);color:var(--cc-text);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}
.cc-cfgNote{margin:0;color:var(--cc-text-2);font-size:12px;line-height:1.6}
.cc-version{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;width:100%;min-width:0;font-size:12px;color:var(--cc-text-2)}
.cc-versionTitle{font-weight:600;color:var(--cc-text);white-space:nowrap}
.cc-versionKv{display:inline-flex;align-items:baseline;gap:4px;color:var(--cc-text-2);font-size:12px;font-variant-numeric:tabular-nums}
.cc-versionValue{color:var(--cc-text);font-variant-numeric:tabular-nums}
.cc-versionState{min-width:0;color:var(--cc-text-2);overflow-wrap:anywhere}
.cc-versionState[data-state="update"]{color:var(--cc-accent)}
.cc-versionState[data-state="error"]{color:var(--cc-danger)}
.cc-versionMsg{min-width:0;overflow-wrap:anywhere}
.cc-versionMsg[data-tone="ok"]{color:var(--cc-accent)}
.cc-versionMsg[data-tone="error"]{color:var(--cc-danger)}
.cc-versionSpacer{flex:1 1 auto}
@media (max-width:520px){.cc-cfg{padding:16px}.cc-version{gap:4px 8px}}
@media (max-height:520px){.cc-version{gap:2px 8px;font-size:11px}.cc-version .cc-cfgBtn{height:24px;padding:0 8px}}
/* @AI-End Gl2Tl 20261203 Claude Code */
/* @AI-End Cq8gX 20261119 DSH */
/* @AI-End Tq3vL 20261119 Claude Code */
`;
    // @AI-End Kt4mR 20261113 DSH

    // @AI-Begin Ut2vB 20261113 DSH
    /**
     * 把任意抛出物转成可读文本。
     * @param error - 抛出物。
     * @returns 文本。
     */
    function messageOf(error) {
      if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message;
      return String(error);
    }

    /**
     * 判断是否为 AbortController 触发的取消（取消不是错误，不展示）。
     * @param error - 抛出物。
     * @returns 是否取消。
     */
    function isAbortError(error) {
      return error !== null && typeof error === 'object' && error.name === 'AbortError';
    }

    /**
     * 请求一条 Host 同源 JSON 路由；非 2xx 或 `ok:false` 一律抛出可读错误。
     * @param urlPath - 同源路径。
     * @param options - `method` / `body` / `signal` / `allowFailure`。
     * @returns 解码后的响应体。
     */
    async function requestJson(urlPath, options) {
      const settings = options ?? {};
      const headers = { accept: 'application/json' };
      const init = { method: settings.method ?? 'GET', headers, credentials: 'same-origin' };
      if (settings.signal !== undefined) init.signal = settings.signal;
      if (settings.body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(settings.body);
      }
      let response;
      try {
        response = await fetch(urlPath, init);
      } catch (caught) {
        if (isAbortError(caught)) throw caught;
        throw new Error(t('error.network', { error: messageOf(caught) }));
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.ok !== true) {
        const detail = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : '';
        throw new Error(detail !== '' ? detail : t('error.http', { status: response.status }));
      }
      if (body === null || typeof body !== 'object') throw new Error(t('error.invalidResponse'));
      if (settings.allowFailure !== true && body.ok !== true) {
        const detail = typeof body.error === 'string' && body.error !== '' ? body.error : t('error.invalidResponse');
        throw new Error(detail);
      }
      return body;
    }

    /**
     * 尝试用旧 API 兜底复制文本（clipboard 不可用时的降级路径）。
     * @param text - 要复制的文本。
     * @returns 是否成功。
     */
    function legacyCopy(text) {
      if (typeof document === 'undefined') return false;
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', 'readonly');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = typeof document.execCommand === 'function' && document.execCommand('copy') === true;
        area.remove();
        return ok;
      } catch {
        return false;
      }
    }
    // @AI-End Ut2vB 20261113 DSH

    // @AI-Begin Fm5nD 20261113 DSH
    /**
     * 格式化耗时：`812ms` / `12.3s` / `2m05s` / `1h03m`。
     * @param value - 毫秒。
     * @returns 文本。
     */
    function formatDuration(value) {
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms <= 0) return '0s';
      if (ms < 1000) return Math.round(ms) + 'ms';
      const seconds = ms / 1000;
      if (seconds < 60) return seconds.toFixed(1) + 's';
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return String(minutes) + 'm' + String(Math.round(seconds - minutes * 60)).padStart(2, '0') + 's';
      const hours = Math.floor(minutes / 60);
      return String(hours) + 'h' + String(minutes - hours * 60) + 'm';
    }

    /**
     * 格式化美元金额（与 Host 返回文本一致的小数位）。
     * @param value - 美元。
     * @returns `$0.0000` 形式。
     */
    function formatCost(value) {
      const usd = Number(value);
      if (!Number.isFinite(usd) || usd < 0) return '$0.0000';
      return '$' + usd.toFixed(4);
    }

    /**
     * 格式化事件时间（时:分:秒），非法值返回空串。
     * @param value - epoch 毫秒。
     * @returns 文本。
     */
    function formatClock(value) {
      const stamp = Number(value);
      if (!Number.isFinite(stamp) || stamp <= 0) return '';
      try {
        return new Date(stamp).toLocaleTimeString([], { hour12: false });
      } catch {
        return '';
      }
    }

    /**
     * 一个任务的展示耗时：结束后取实际跨度，运行中用 Host 上报值或本地推算。
     * @param job - JobSummary。
     * @returns 毫秒。
     */
    function jobDurationMs(job) {
      const started = Number(job.startedAt);
      const finished = Number(job.finishedAt);
      const reported = Number(job.durationMs);
      if (Number.isFinite(finished) && finished > 0 && Number.isFinite(started) && started > 0) {
        return Math.max(0, finished - started);
      }
      if (Number.isFinite(reported) && reported > 0) return reported;
      if (Number.isFinite(started) && started > 0) return Math.max(0, Date.now() - started);
      return 0;
    }

    /**
     * 安全序列化为可读 JSON。
     * @param value - 任意值。
     * @returns 文本。
     */
    function prettyJson(value) {
      if (value === undefined) return '';
      try {
        const text = JSON.stringify(value, null, 2);
        return typeof text === 'string' ? text : String(value);
      } catch {
        return String(value);
      }
    }

    /**
     * 取非空字符串，否则回退。
     * @param value - 候选值。
     * @param fallback - 回退文案。
     * @returns 文本。
     */
    function textOr(value, fallback) {
      return typeof value === 'string' && value !== '' ? value : fallback;
    }
    // @AI-End Fm5nD 20261113 DSH

    // @AI-Begin Uv5nQ 20261113 DSH
    /**
     * 会话 id 的短展示形式：前 6 位 + 省略号 + 后 4 位。
     *
     * 只用于列表作用域说明这类窄栏位；完整 id 仍在工具栏完整显示并可复制。
     *
     * @param value - DSH 会话 id。
     * @returns 短 id；空值返回空串；长度不足 13 位时原样返回。
     */
    function shortSessionId(value) {
      const text = typeof value === 'string' ? value.trim() : '';
      if (text === '') return '';
      if (text.length <= 12) return text;
      return text.slice(0, 6) + '…' + text.slice(-4);
    }
    // @AI-End Uv5nQ 20261113 DSH

    // @AI-Begin Hp7cJ 20261113 DSH
    /**
     * 是否处于进行中状态（契约 §3）。
     * @param status - 任务状态。
     * @returns 是否进行中。
     */
    function isActiveStatus(status) {
      return ACTIVE_STATUSES.indexOf(status) !== -1;
    }

    /**
     * 任务状态 → 文案键，未知状态回落到「未知」。
     * @param status - 任务状态。
     * @returns 文案键。
     */
    function jobStatusKey(status) {
      const known = ['starting', 'running', 'completed', 'failed', 'killed', 'timeout'];
      return known.indexOf(status) === -1 ? 'label.unknown' : 'jobStatus.' + status;
    }

    /**
     * 结束得不好的任务状态用错误色显示。
     * @param status - 任务状态。
     * @returns 是否需要错误色。
     */
    function isBadStatus(status) {
      return status === 'failed' || status === 'killed' || status === 'timeout';
    }

    /**
     * 校验一个事件对象的最小形状（seq 数字 + type 字符串）。
     * @param value - 候选值。
     * @returns 是否像事件。
     */
    function isEvent(value) {
      if (value === null || typeof value !== 'object') return false;
      if (!Number.isFinite(Number(value.seq))) return false;
      return typeof value.type === 'string' && value.type !== '';
    }

    /**
     * 校验一个任务对象的最小形状。
     * @param value - 候选值。
     * @returns 是否像 JobSummary。
     */
    function isJob(value) {
      return value !== null && typeof value === 'object' && typeof value.id === 'string' && value.id !== '';
    }

    /**
     * 按 seq 去重合并事件，并按上限裁掉最旧的；不修改入参。
     * @param previous - 已有事件。
     * @param incoming - 本次增量事件。
     * @param limit - 本地保留上限。
     * @returns `{ list, overflow }`，overflow 为被裁掉的条数。
     */
    function mergeEventList(previous, incoming, limit) {
      const base = Array.isArray(previous) ? previous : [];
      const seen = new Set();
      for (let index = 0; index < base.length; index += 1) seen.add(Number(base[index].seq));
      const added = [];
      const source = Array.isArray(incoming) ? incoming : [];
      for (let index = 0; index < source.length; index += 1) {
        const event = source[index];
        if (isEvent(event) !== true) continue;
        const seq = Number(event.seq);
        if (seen.has(seq)) continue;
        seen.add(seq);
        added.push(event);
      }
      let list = base;
      if (added.length > 0) {
        list = base.concat(added).sort((left, right) => Number(left.seq) - Number(right.seq));
      }
      const overflow = Math.max(0, list.length - limit);
      if (overflow > 0) list = list.slice(overflow);
      return { list, overflow };
    }

    /**
     * 从事件数组里取最大的 seq。
     * @param events - 事件数组。
     * @param fallback - 空数组时的回退值。
     * @returns 最大 seq。
     */
    function maxSeqOf(events, fallback) {
      if (Array.isArray(events) !== true || events.length === 0) return fallback;
      let max = fallback;
      for (let index = 0; index < events.length; index += 1) {
        const seq = Number(events[index].seq);
        if (Number.isFinite(seq) && seq > max) max = seq;
      }
      return max;
    }

    /**
     * 事件类型 → 序号，用于「未知类型」兜底展示时保持稳定。
     * @param event - 事件。
     * @returns 文本。
     */
    function summarizeUnknown(event) {
      try {
        const text = JSON.stringify(event);
        return typeof text === 'string' ? text.slice(0, 400) : '';
      } catch {
        return '';
      }
    }
    // @AI-End Hp7cJ 20261113 DSH

    // @AI-Begin Kd2sV 20261113 DSH
    /**
     * 展开箭头：收起向右、展开向下（180ms 内只做 transform）。
     * @param props - `open`。
     * @returns 内联 SVG。
     */
    function IconChevron({ open }) {
      return h('svg', {
        width: 12,
        height: 12,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: {
          flex: '0 0 auto',
          // @AI-Begin Wx7rT 20261113 DSH
          color: 'var(--cc-text-2)',
          // @AI-End Wx7rT 20261113 DSH
          transform: open === true ? 'rotate(90deg)' : 'none',
          transition: 'transform 180ms ease-out',
        },
      }, h('path', { d: 'M6 4.5 10 8 6 11.5' }));
    }

    /**
     * 「重新探测」图标：带箭头的圆弧，1.5px 线宽。
     * @returns 内联 SVG。
     */
    function IconRefresh() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M13 8a5 5 0 1 1-1.46-3.54' }),
        h('path', { d: 'M13.2 2.8v2.8h-2.8' }));
    }

    /**
     * 「取消任务」图标：圆角方块。
     * @returns 内联 SVG。
     */
    function IconStop() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }, h('rect', { x: 4.5, y: 4.5, width: 7, height: 7, rx: 1.5 }));
    }

    /**
     * 「复制」图标：两张叠放纸片。
     * @returns 内联 SVG。
     */
    function IconCopy() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('rect', { x: 6.2, y: 6.2, width: 6.3, height: 6.3, rx: 1.5 }),
        h('path', { d: 'M9.8 6.2V3.5H3.5v6.3h2.7' }));
    }

    /**
     * 「回到最新」图标：向下箭头。
     * @returns 内联 SVG。
     */
    function IconArrowDown() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M8 3.5v9' }),
        h('path', { d: 'M4.5 9 8 12.5 11.5 9' }));
    }
    // @AI-End Kd2sV 20261113 DSH

    // @AI-Begin Lc8fW 20261113 DSH
    /**
     * 事件时间戳（灰色 12px，右对齐）。
     * @param props - `at`。
     * @returns 文本或 null。
     */
    function EventTime({ at }) {
      const text = formatClock(at);
      if (text === '') return null;
      return h('span', { className: 'cc-time' }, text);
    }

    /**
     * 可折叠卡片：标题 + 元信息 + 展开内容。
     * @param props - `title` / `titleMono` / `meta` / `tag` / `time` / `surface` / `children`。
     * @returns 卡片元素。
     */
    function CollapseCard(props) {
      const { title, titleMono, meta, tag, time, surface, children } = props;
      const [open, setOpen] = useState(false);
      // @AI-Begin Tg5zX 20261119 Claude Code
      return h('div', { className: 'cc-panel' + (surface === true ? ' cc-panel--surface' : '') },
      // @AI-End Tg5zX 20261119 Claude Code
        h('button', {
          type: 'button',
          className: 'cc-cardHead',
          'aria-expanded': open,
          onClick: () => setOpen((current) => current !== true),
        },
          h(IconChevron, { open }),
          h('span', { className: 'cc-cardTitle' + (titleMono === true ? ' cc-cardTitle--mono' : '') }, title),
          meta === undefined || meta === '' ? null : h('span', { className: 'cc-cardMeta cc-cardMeta--grow' }, meta),
          tag === undefined ? null : h('span', { className: 'cc-tagFail' }, tag),
          h(EventTime, { at: time })),
        open === true ? h('div', { className: 'cc-cardBody' }, children) : null);
    }

    /**
     * 一行「标签 + 值」，用于 init 卡片网格。
     * @param props - `label` / `value` / `mono`。
     * @returns 网格单元。
     */
    function Kv({ label, value, mono }) {
      return h('div', { className: 'cc-kv' },
        h('p', { className: 'cc-kvKey' }, label),
        h('p', {
          className: 'cc-kvValue',
          style: mono === true ? { fontFamily: 'ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace', fontSize: '12px' } : undefined,
        }, value));
    }

    /**
     * 小字提示行（notice / log / 未知事件共用）。
     * @param props - `tag` / `tone` / `text` / `at`。
     * @returns 行元素。
     */
    function LineRow({ tag, tone, text, at }) {
      // @AI-Begin Lw2tE 20261119 DSH
      // 与终端行统一：· 字形 + 加粗标签 + 正文 + 右侧时间
      return h('div', { className: 'cc-ev cc-line' },
        h(TermRow, { glyph: '·', tone: 'dim' },
          h('div', { className: 'cc-termLine' },
            h('span', { className: 'cc-lineTag' + (tone === 'error' ? ' cc-lineTag--error' : tone === 'warn' ? ' cc-lineTag--warn' : '') }, tag),
            h('span', { className: 'cc-lineText' }, text),
            h(EventTime, { at }))));
      // @AI-End Lw2tE 20261119 DSH
    }
    // @AI-End Lc8fW 20261113 DSH

    // @AI-Begin Mv4qX 20261113 DSH
    /**
     * `status` 事件：小字灰条，映射 starting/running/closing/done。
     * @param props - `event`。
     * @returns 灰条元素。
     */
    function StatusEvent({ event }) {
      const statusKeys = {
        starting: 'event.status.starting',
        running: 'event.status.running',
        closing: 'event.status.closing',
        done: 'event.status.done',
      };
      const status = statusKeys[event.status] === undefined ? 'running' : event.status;
      const detail = typeof event.detail === 'string' ? event.detail : '';
      return h('div', { className: 'cc-ev cc-statusLine' },
        h('span', { className: 'cc-dot' + (status === 'running' ? ' cc-dot--on' : ''), 'aria-hidden': true }),
        h('span', null, t(statusKeys[status])),
        detail === '' ? null : h('span', { className: 'cc-statusDetail' }, detail),
        h(EventTime, { at: event.at }));
    }

    /**
     * `init` 事件：折叠卡片，展示 cwd / model / permission / 工具数 / MCP 异常数。
     * @param props - `event`。
     * @returns 初始化卡片。
     */
    function InitEvent({ event }) {
      // @AI-Begin Qw8nE 20261119 DSH
      // 整页与侧栏共用同一份终端 init 行，避免两套实现漂移
      return h(CompactInit, { event });
      // @AI-End Qw8nE 20261119 DSH
    }

    /**
     * `thinking` 事件：默认折叠的灰块，标题「思考」+ 字数。
     * @param props - `event`。
     * @returns 思考卡片。
     */
    function ThinkingEvent({ event }) {
      // @AI-Begin Th8yF 20261119 DSH
      // 整页与侧栏共用同一份终端思考行
      return h(CompactThinking, { event });
      // @AI-End Th8yF 20261119 DSH
    }

    /**
     * `text` 事件：正文段落，保留换行。
     * @param props - `event`。
     * @returns 段落。
     */
    function TextEvent({ event }) {
      const text = typeof event.text === 'string' ? event.text : '';
      // @AI-Begin Tx5nD 20261119 Claude Code
      return h(TermRow, { glyph: '⏺' },
        // @AI-Begin Tn5sA 20261119 DSH
        h('div', { className: 'cc-termText' }, text));
      // @AI-End Tn5sA 20261119 DSH
      // @AI-End Tx5nD 20261119 Claude Code
    }

    /**
     * `tool_result` 事件：折叠块，isError 时标题带「失败」前缀。
     * @param props - `event` / `nested`。
     * @returns 结果块。
     */
    function ToolResultEvent({ event, nested }) {
      const [open, setOpen] = useState(false);
      const text = typeof event.text === 'string' ? event.text : '';
      const chars = Number.isFinite(Number(event.chars)) ? Number(event.chars) : text.length;
      const name = typeof event.name === 'string' && event.name !== '' ? event.name : '';
      const failed = event.isError === true;
      const title = (failed === true ? t('label.failed') + ' · ' : '') + t('event.toolResult');
      const meta = name === '' ? t('label.charCount', { count: chars }) : name + ' · ' + t('label.charCount', { count: chars });
      // @AI-Begin Tr5rE 20261119 DSH
      // 孤立结果（没有配对的 tool_use）也用终端缩进行，不再用卡片
      return h(TermRow, { glyph: '⎿', tone: failed === true ? 'bad' : 'dim' },
        h('button', {
          type: 'button',
          className: 'cc-termHead',
          'aria-expanded': open,
          onClick: () => setOpen((current) => current !== true),
        },
          h('span', { className: 'cc-termName' }, title),
          h('span', { className: 'cc-termMeta' }, meta)),
        open === true
          ? h('div', { className: 'cc-termSub cc-termSub--in' },
            h('pre', { className: 'cc-termOut' + (failed === true ? ' cc-termOut--bad' : '') }, text))
          : null);
      // @AI-End Tr5rE 20261119 DSH
    }

    /**
     * `tool_use` 事件：标题为工具名，副标题为一行 summary；展开看 input JSON。
     * 同 toolId 的 `tool_result` 紧跟其后渲染（折叠）。
     * @param props - `event` / `result`。
     * @returns 工具卡片。
     */
    function ToolUseEvent({ event, result }) {
      // @AI-Begin Wf3mJ 20261118 Claude Code
      return h(ToolStep, { event, result, variant: 'page' });
      // @AI-End Wf3mJ 20261118 Claude Code
    }

    // @AI-Begin Tr7mB 20261119 Claude Code
    /** 终端行：左侧字形 + 右侧内容，glyph 固定 12px 宽。 */
    function TermRow({ glyph, tone, children }) {
      return h('div', { className: 'cc-termRow' },
        h('span', { className: 'cc-termGlyph' + (tone === undefined || tone === '' ? '' : ' cc-termGlyph--' + tone), 'aria-hidden': true }, glyph),
        h('div', { className: 'cc-termBody' }, children));
    }
    // @AI-End Tr7mB 20261119 Claude Code

    /**
     * `permission` 事件：请求阶段给出「需要授权」与行内允许/拒绝按钮；决定阶段展示结果。
     * @param props - `event` / `onPermission`（行内按钮的提交回调）。
     * @returns 行元素或权限卡片。
     */
    // @AI-Begin Pv3aZ 20261119 Claude Code
    function PermissionEvent({ event, onPermission }) {
      const name = textOr(event.toolName, t('label.unknown'));
      const requestId = typeof event.requestId === 'string' ? event.requestId : '';
      const [submitted, setSubmitted] = useState('');
      // 兼容旧事件：没有 phase 但有 decision 视为决定阶段，否则视为请求阶段
      const phase = event.phase === 'decision' ? 'decision'
        : event.phase === 'request' ? 'request'
          : typeof event.decision === 'string' ? 'decision' : 'request';

      if (phase === 'decision') {
        const allowed = event.decision === 'allow';
        const expired = event.expired === true;
        const label = expired === true
          ? t('label.permissionExpired', { name })
          : allowed === true ? t('label.permissionAllowed', { name }) : t('label.permissionDenied', { name });
        const message = typeof event.message === 'string' ? event.message : '';
        // @AI-Begin Td3wR 20261119 Claude Code
        return h(TermRow, { glyph: '⏺', tone: expired === true || allowed !== true ? 'bad' : 'ok' },
          // @AI-Begin Pu7mC 20261119 DSH
          h('div', { className: 'cc-termText' },
            h('span', { className: 'cc-termResultTitle' }, label)),
          message === '' ? null : h('div', { className: 'cc-termSub cc-termSub--in' },
            h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
            h('span', { className: 'cc-termText' }, message)));
        // @AI-End Pu7mC 20261119 DSH
        // @AI-End Td3wR 20261119 Claude Code
      }

      const summary = permissionInputSummary(event.input, 120);
      const canDecide = typeof onPermission === 'function';
      const locked = submitted !== '' || isPermissionResolved(requestId) === true;
      /** 行内提交：先本地锁定，再交给上层统一发请求。 */
      const decide = (decision) => {
        if (locked === true || canDecide !== true) return;
        setSubmitted(decision);
        void onPermission({ requestId, toolName: event.toolName, decision });
      };
      // @AI-Begin Tv8mC 20261119 Claude Code
      return h(TermRow, { glyph: '⏺', tone: 'warn' },
        // @AI-Begin Pw6mD 20261119 DSH
        h('div', { className: 'cc-termText' },
          h('span', null, t('label.permissionAsk', { name }))),
        summary === '' ? null : h('div', { className: 'cc-termSub cc-termSub--in' },
          h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
          h('span', { className: 'cc-permInlineText' }, summary)),
        canDecide !== true
          ? null
          : h('div', { className: 'cc-permInline' },
            h('button', {
              type: 'button',
              className: 'cc-permBtn cc-permBtn--allow',
              disabled: locked,
              onClick: () => decide('allow'),
            }, t('perm.allow')),
            h('button', {
              type: 'button',
              className: 'cc-permBtn cc-permBtn--deny',
              disabled: locked,
              onClick: () => decide('deny'),
            }, t('perm.deny'))));
      // @AI-End Pw6mD 20261119 DSH
      // @AI-End Tv8mC 20261119 Claude Code
    }
    // @AI-End Pv3aZ 20261119 Claude Code

    /**
     * `notice` 事件：小字条，level 决定前缀。
     * @param props - `event`。
     * @returns 行元素。
     */
    function NoticeEvent({ event }) {
      const level = event.level === 'warn' ? 'warn' : event.level === 'error' ? 'error' : 'info';
      const tag = level === 'error' ? t('label.levelError') : level === 'warn' ? t('label.levelWarn') : t('label.levelInfo');
      const tone = level === 'info' ? 'info' : level;
      return h(LineRow, { tag, tone, text: typeof event.text === 'string' ? event.text : '', at: event.at });
    }

    /**
     * `log` 事件：子进程 stderr，小字条。
     * @param props - `event`。
     * @returns 行元素。
     */
    function LogEvent({ event }) {
      const stream = typeof event.stream === 'string' && event.stream !== '' ? event.stream : 'stderr';
      return h(LineRow, { tag: t('label.stderr'), tone: 'info', text: typeof event.text === 'string' ? event.text : '', at: event.at });
    }

    /**
     * `result` 事件：结果卡片，正文 + turns / cost / duration。
     * @param props - `event`。
     * @returns 结果卡片。
     */
    function ResultEvent({ event }) {
      // @AI-Begin Zx5nQ 20261118 Claude Code
      // @AI-Begin Jk8wT 20261118 Claude Code
      return h(ResultCard, { event, variant: 'page' });
      // @AI-End Jk8wT 20261118 Claude Code
      // @AI-End Zx5nQ 20261118 Claude Code
    }

    /**
     * `error` 事件：错误卡片（中文）。
     * @param props - `event`。
     * @returns 错误卡片。
     */
    function ErrorEvent({ event }) {
      // @AI-Begin Ka8rT 20261118 Claude Code
      // @AI-Begin Lm4yB 20261118 Claude Code
      return h(ResultCard, { event, error: true, variant: 'page' });
      // @AI-End Lm4yB 20261118 Claude Code
      // @AI-End Ka8rT 20261118 Claude Code
    }

    /**
     * 未知事件类型：小字一行，保留原始 payload 便于排查。
     * @param props - `event`。
     * @returns 行元素。
     */
    function UnknownEvent({ event }) {
      const label = typeof event.type === 'string' && event.type !== '' ? event.type : t('label.unknownEvent');
      return h(LineRow, { tag: label, tone: 'info', text: summarizeUnknown(event), at: event.at });
    }
    // @AI-End Mv4qX 20261113 DSH

    // @AI-Begin Nw6zK 20261113 DSH
    /**
     * 左栏任务行：label / 状态 / 耗时·花费。
     * @param props - `job` / `selected` / `onSelect`。
     * @returns 任务行按钮。
     */
    function JobRow({ job, selected, onSelect }) {
      const status = typeof job.status === 'string' ? job.status : '';
      const statusText = t(jobStatusKey(status));
      const meta = formatDuration(jobDurationMs(job)) + ' · ' + formatCost(job.costUsd);
      return h('li', null,
        h('button', {
          type: 'button',
          className: 'cc-job' + (selected === true ? ' cc-job--on' : ''),
          'aria-pressed': selected === true,
          onClick: () => onSelect(job.id),
        },
          h('span', { className: 'cc-jobTop' },
            h('span', { className: 'cc-jobLabel' }, textOr(job.label, job.id)),
            h('span', { className: 'cc-jobStatus' + (isBadStatus(status) === true ? ' cc-jobStatus--bad' : '') }, statusText)),
          h('span', { className: 'cc-jobMeta' }, meta)));
    }

    /**
     * 左栏任务列表。
     *
     * 任务集合由 Host 按会话过滤（`/state?sessionId=` 只返回本会话发起的任务），
     * 这里不再做二次过滤或分组；标题下那行只负责把「本会话」这个作用域讲清楚。
     *
     * @param props - `jobs` / `selectedJobId` / `sessionId` / `onSelect`。
     * @returns 列表元素。
     */
    function JobList({ jobs, selectedJobId, sessionId, onSelect }) {
      const scope = shortSessionId(sessionId);
      const scopeText = scope === '' ? t('label.scopeUnbound') : t('label.scopeSession', { scope });
      return h('aside', { className: 'cc-jobs' },
        h('div', { className: 'cc-jobsHead' },
          h('span', { className: 'cc-jobsTitle' }, t('label.listTitle')),
          h('span', null, String(jobs.length))),
        h('p', { className: 'cc-jobsScope' }, scopeText),
        jobs.length === 0
          ? h('p', { className: 'cc-emptyHint', style: { padding: '0 16px' } }, t('label.listEmpty'))
          : h('ul', { className: 'cc-jobsList' },
            jobs.map((job) => h(JobRow, {
              key: job.id,
              job,
              selected: job.id === selectedJobId,
              onSelect,
            }))));
    }
    // @AI-End Nw6zK 20261113 DSH

    // @AI-Begin Px3bM 20261113 DSH
    /**
     * 事件流滚动区：默认跟随最新，用户上滚超过 32px 暂停并显示「回到最新」。
     * @param props - `events` / `resetKey` / `emptyTitle` / `emptyHint` / `onPermission`。
     * @returns 滚动区 + 回到底部按钮。
     */
    // @AI-Begin Ew5bC 20261119 Claude Code
    function EventStream({ events, resetKey, emptyTitle, emptyHint, onPermission }) {
    // @AI-End Ew5bC 20261119 Claude Code
      const scrollRef = useRef(null);
      const [following, setFollowing] = useState(true);

      /** 切换任务时恢复跟随并贴底。 */
      useEffect(() => {
        setFollowing(true);
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      }, [resetKey]);

      /** 有新增事件且处于跟随态时贴底（用 scrollTop 赋值，不触发 smooth 动画）。 */
      useEffect(() => {
        if (following !== true) return;
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      }, [events, following]);

      /** 距底部超过阈值即视为用户暂停跟随。 */
      const handleScroll = () => {
        const node = scrollRef.current;
        if (node === null) return;
        const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
        setFollowing(distance <= FOLLOW_THRESHOLD_PX);
      };

      /** 回到最新：恢复跟随并立即贴底。 */
      const backToLatest = () => {
        setFollowing(true);
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      };

      const toolResults = useMemo(() => {
        const map = new Map();
        for (let index = 0; index < events.length; index += 1) {
          const event = events[index];
          if (event.type !== 'tool_result') continue;
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          if (toolId === '' || map.has(toolId)) continue;
          map.set(toolId, event);
        }
        return map;
      }, [events]);

      const attachedSeq = useMemo(() => {
        const set = new Set();
        for (let index = 0; index < events.length; index += 1) {
          const event = events[index];
          if (event.type !== 'tool_use') continue;
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          if (toolId === '') continue;
          const result = toolResults.get(toolId);
          if (result !== undefined && Number(result.seq) > Number(event.seq)) set.add(Number(result.seq));
        }
        return set;
      }, [events, toolResults]);

      const rows = [];
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        const seq = Number(event.seq);
        if (attachedSeq.has(seq)) continue;
        const key = 'e' + String(seq);
        if (event.type === 'status') rows.push(h(StatusEvent, { key, event }));
        else if (event.type === 'init') rows.push(h(InitEvent, { key, event }));
        else if (event.type === 'thinking') rows.push(h(ThinkingEvent, { key, event }));
        else if (event.type === 'text') rows.push(h(TextEvent, { key, event }));
        else if (event.type === 'tool_use') {
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          rows.push(h(ToolUseEvent, { key, event, result: toolId === '' ? null : toolResults.get(toolId) }));
        } else if (event.type === 'tool_result') rows.push(h(ToolResultEvent, { key, event }));
        // @AI-Begin Er7dD 20261119 Claude Code
        else if (event.type === 'permission') rows.push(h(PermissionEvent, { key, event, onPermission }));
        // @AI-End Er7dD 20261119 Claude Code
        else if (event.type === 'notice') rows.push(h(NoticeEvent, { key, event }));
        else if (event.type === 'log') rows.push(h(LogEvent, { key, event }));
        else if (event.type === 'result') rows.push(h(ResultEvent, { key, event }));
        else if (event.type === 'error') rows.push(h(ErrorEvent, { key, event }));
        else rows.push(h(UnknownEvent, { key, event }));
      }

      return h(Fragment, null,
        h('div', { className: 'cc-stream', ref: scrollRef, onScroll: handleScroll },
          h('div', { className: 'cc-streamInner' },
            events.length === 0
              ? h('div', { className: 'cc-empty' },
                h('p', { className: 'cc-emptyTitle' }, emptyTitle),
                emptyHint === '' ? null : h('p', { className: 'cc-emptyHint' }, emptyHint))
              : rows)),
        following === true
          ? null
          : h('button', { type: 'button', className: 'cc-toLatest', onClick: backToLatest },
            h(IconArrowDown, null),
            t('action.backToLatest')));
    }
    // @AI-End Px3bM 20261113 DSH

    // @AI-Begin Hn3cL 20261118 Claude Code
    /** 复制文本：优先 Clipboard API，失败降级到 execCommand。 */
    async function copyText(value) {
      if (typeof value !== 'string' || value === '') return false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined
          && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(value);
          return true;
        }
      } catch {
        /* 降级到 execCommand */
      }
      return legacyCopy(value) === true;
    }

    /** 截断单行文本，超出补省略号。 */
    function truncateLabel(value, max) {
      const text = typeof value === 'string' ? value : '';
      const limit = Number.isFinite(Number(max)) ? Number(max) : 12;
      return text.length > limit ? text.slice(0, limit) + '…' : text;
    }

    /**
     * 工具步骤行：整页与侧栏共用。
     *
     * 合并同 toolId 的 tool_result：无结果为「运行中」，isError 为「失败」，否则按耗时显示「完成」。
     *
     * @param props - `event` / `result` / `variant`（'compact' 走紧凑样式）。
     * @returns 工具卡片。
     */
    // @AI-Begin Ts9kH 20261119 Claude Code
    function ToolStep({ event, result, variant }) {
      const [open, setOpen] = useState(false);
      // @AI-Begin Tk6pW 20261119 DSH
      // 终端行不叠绝对时间：耗时已在 meta 里
      const name = typeof event.name === 'string' && event.name !== '' ? event.name : t('label.unknown');
      const summary = typeof event.summary === 'string' ? event.summary : '';
      const finished = result !== null && result !== undefined;
      const failed = finished === true && result.isError === true;
      const state = finished !== true ? 'run' : failed === true ? 'bad' : 'ok';
      const startedAt = Number(event.at);
      const endedAt = finished === true ? Number(result.at) : NaN;
      const elapsed = Number.isFinite(startedAt) && Number.isFinite(endedAt) && endedAt > startedAt
        ? formatDuration(endedAt - startedAt)
        : '';
      // @AI-Begin Tw4mF 20261119 DSH
      // 失败行只写「失败」，不再出现「完成 · 失败」这种自相矛盾的状态
      const meta = finished !== true
        ? t('compact.toolRunning')
        : failed === true
          ? t('term.failed') + (elapsed === '' ? '' : ' · ' + elapsed)
          : (elapsed === '' ? t('compact.toolDone') : elapsed);
      // @AI-End Tw4mF 20261119 DSH
      const resultText = finished === true && typeof result.text === 'string' ? result.text : '';
      // 预览只取前 3 行 / 200 字，避免长输出把终端撑开
      let preview = resultText.split('\n').slice(0, 3).join('\n');
      if (preview.length > 200) preview = preview.slice(0, 200);
      if (preview !== resultText) preview += '…';
      return h('div', { className: 'cc-ev cc-step' },
        h(TermRow, { glyph: '⏺', tone: state === 'bad' ? 'bad' : undefined },
          h('button', {
            type: 'button',
            className: 'cc-termHead',
            'aria-expanded': open,
            onClick: () => setOpen((current) => current !== true),
          },
            h('span', { className: 'cc-termName' }, name),
            summary === '' ? null : h('span', { className: 'cc-termArgs' }, '(' + summary + ')'),
            h('span', { className: 'cc-termMeta' }, meta))),
      // @AI-End Tk6pW 20261119 DSH
        finished !== true
          ? null
          : h('div', { className: 'cc-termSub' },
            h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
            h('pre', { className: 'cc-termOut' + (failed === true ? ' cc-termOut--bad' : '') }, open === true ? resultText : preview)),
        open === true
          ? h('div', { className: 'cc-termSub' },
            h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
            h('pre', { className: 'cc-pre cc-stepPre' }, prettyJson(event.input)))
          : null);
    }
    // @AI-End Ts9kH 20261119 Claude Code

    // @AI-Begin Tl6yN 20261119 Claude Code
    /**
     * 结果行：整页与侧栏共用；正文超过 12 行折叠，附 meta、subtype 与复制。
     * @param props - `event` / `error`（error 事件用 message 作为正文）/ `variant`。
     * @returns 终端结果行。
     */
    function ResultCard({ event, error, variant }) {
      const compact = variant === 'compact';
      const [copied, setCopied] = useState(false);
      const [showAll, setShowAll] = useState(false);
      const timerRef = useRef(null);
      const isError = error === true;
      const failed = isError === true || event.isError === true;
      const body = isError === true
        ? typeof event.message === 'string' ? event.message : t('label.unknown')
        : typeof event.text === 'string' ? event.text : '';
      const meta = isError === true
        ? ''
        : [
          t('label.turns') + ' ' + String(Number.isFinite(Number(event.numTurns)) ? Number(event.numTurns) : 0),
          t('label.cost') + ' ' + formatCost(event.costUsd),
          t('label.duration') + ' ' + formatDuration(event.durationMs),
        ].join(' · ');
      useEffect(() => () => {
        if (timerRef.current !== null) clearTimeout(timerRef.current);
      }, []);
      /** 复制结果正文，2 秒后回落按钮文案。 */
      const handleCopy = async () => {
        const ok = await copyText(body);
        if (ok !== true) return;
        setCopied(true);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, 2000);
      };
      const bodyLines = body.split('\n');
      const longBody = bodyLines.length > 12;
      const shownBody = longBody === true && showAll !== true
        ? bodyLines.slice(0, 12).join('\n') + '\n…'
        : body;
      // @AI-Begin Cy9eK 20261119 DSH
      // 结果行：标题 + 元信息 + 复制按钮同处一行；正文放 ⎿ 缩进块内
      return h('div', { className: 'cc-ev' },
        h('div', { className: 'cc-result' + (compact !== true ? ' cc-result--page' : ' cc-result--compact') },
          h(TermRow, { glyph: '⏺', tone: failed === true ? 'bad' : 'ok' },
            h('div', { className: 'cc-termLine' },
              h('span', { className: 'cc-termResultTitle' }, failed === true ? t('term.failed') : t('term.done')),
              meta === '' ? null : h('span', { className: 'cc-termMeta' }, meta),
              h('button', {
                type: 'button',
                className: 'cc-termCopy',
                onClick: () => { void handleCopy(); },
                disabled: body === '',
              }, copied === true ? t('compact.copied') : t('compact.copy'))),
            h('div', { className: 'cc-termSub cc-termSub--in' },
              h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
              h('div', { className: 'cc-termBody' },
                body === ''
                  ? h('span', { className: 'cc-emptyHint' }, t('label.noResultText'))
                  : h('pre', { className: 'cc-termOut' }, shownBody),
                longBody === true
                  ? h('button', {
                    type: 'button',
                    className: 'cc-termMore',
                    onClick: () => setShowAll((current) => current !== true),
                  }, showAll === true ? t('term.less') : t('term.more'))
                  : null)))));
      // @AI-End Cy9eK 20261119 DSH
    }
    // @AI-End Tl6yN 20261119 Claude Code

    // @AI-Begin Tc2sF 20261119 Claude Code
    /** 思考行：默认折叠，标题带字数，展开后终端内滚动。 */
    function CompactThinking({ event }) {
      const [open, setOpen] = useState(false);
      const text = typeof event.text === 'string' ? event.text : '';
      return h(TermRow, { glyph: '✻', tone: 'dim' },
        h('button', {
          type: 'button',
          className: 'cc-termHead',
          'aria-expanded': open,
          onClick: () => setOpen((current) => current !== true),
        },
          h('span', { className: 'cc-termName' }, t('term.thinking', { count: text.length }))),
        open === true
          ? h('div', { className: 'cc-termSub cc-termSub--in' },
            h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
            h('pre', { className: 'cc-termOut', style: { maxHeight: '240px' } }, text))
          : null);
    }
    // @AI-End Tc2sF 20261119 Claude Code

    // @AI-Begin Ti4pJ 20261119 Claude Code
    /** init 事件：终端命令行一行，展开看 cwd / 工具数 / MCP 异常数。 */
    function CompactInit({ event }) {
      const [open, setOpen] = useState(false);
      const tools = Array.isArray(event.tools) ? event.tools : [];
      const mcp = Array.isArray(event.mcpServers) ? event.mcpServers : [];
      const badMcp = mcp.filter((item) => item !== null && typeof item === 'object'
        && typeof item.status === 'string'
        && ['connected', 'ok', 'ready', 'running'].indexOf(item.status) === -1).length;
      const parts = [event.model, event.permissionMode]
        .filter((value) => typeof value === 'string' && value !== '');
      const mcpText = mcp.length === 0 ? t('label.none') : t('label.mcpValue', { errors: badMcp, total: mcp.length });
      return h(TermRow, { glyph: '$', tone: 'dim' },
        h('button', {
          type: 'button',
          className: 'cc-termHead',
          'aria-expanded': open,
          onClick: () => setOpen((current) => current !== true),
        },
          h('span', { className: 'cc-termName' }, t('term.prompt')),
          parts.length === 0 ? null : h('span', { className: 'cc-termArgs' }, parts.join(' · '))),
        open === true
          ? h('div', { className: 'cc-termSub cc-termSub--in' },
            h('span', { className: 'cc-termGlyph cc-termGlyph--dim', 'aria-hidden': true }, '⎿'),
            h('div', { className: 'cc-termText' },
              t('label.cwd') + ' · ' + textOr(event.cwd, t('label.unknown')) + '\n'
              + t('label.tools') + ' · ' + t('label.toolCount', { count: tools.length }) + '\n'
              + t('label.mcp') + ' · ' + mcpText))
          : null);
    }
    // @AI-End Ti4pJ 20261119 Claude Code

    /**
     * 从事件推导当前活动条文案。
     * @param events - 事件列表。
     * @param active - 任务是否进行中。
     * @returns `{ text, pulse }` 或 null（不显示活动条）。
     */
    function deriveActivity(events, active) {
      if (active !== true) return null;
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.type !== 'tool_use') continue;
        const toolId = typeof event.toolId === 'string' ? event.toolId : '';
        const done = toolId !== '' && events.some((other) => other.type === 'tool_result'
          && other.toolId === toolId && Number(other.seq) > Number(event.seq));
        if (done === true) break;
        const input = event.input !== null && typeof event.input === 'object' ? event.input : {};
        const filePath = typeof input.file_path === 'string' ? input.file_path : '';
        const name = typeof event.name === 'string' && event.name !== '' ? event.name : t('label.unknown');
        if (filePath !== '' && name === 'Write') return { text: t('compact.activity.write', { path: filePath }), pulse: true };
        if (filePath !== '' && (name === 'Edit' || name === 'MultiEdit')) return { text: t('compact.activity.edit', { path: filePath }), pulse: true };
        if (filePath !== '' && name === 'Read') return { text: t('compact.activity.read', { path: filePath }), pulse: true };
        const summary = typeof event.summary === 'string' ? event.summary : '';
        return {
          text: summary === ''
            ? t('compact.activity.tool', { name })
            : t('compact.activity.toolDetail', { name, detail: summary }),
          pulse: true,
        };
      }
      // 工具都已完成：回看最近一段正文/思考，避免停在上一条工具结果上
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.type === 'thinking') return { text: t('compact.activity.thinking'), pulse: true };
        if (event.type === 'text') return { text: t('compact.activity.text'), pulse: true };
        if (event.type === 'tool_use') break;
      }
      return { text: t('compact.activity.waiting'), pulse: true };
    }

    /**
     * 侧栏时间线：工具步骤合并结果，诊断类事件收进底部折叠。
     * @param props - `events` / `emptyTitle` / `emptyHint`。
     * @returns 时间线元素。
     */
    // @AI-Begin Np6zD 20261118 Claude Code
    // @AI-Begin Ct2eE 20261119 Claude Code
    function CompactTimeline({ events, emptyTitle, emptyHint, variant, onPermission }) {
    // @AI-End Ct2eE 20261119 Claude Code
    // @AI-End Np6zD 20261118 Claude Code
      const [diagOpen, setDiagOpen] = useState(false);
      const toolResults = useMemo(() => {
        const map = new Map();
        for (let index = 0; index < events.length; index += 1) {
          const event = events[index];
          if (event.type !== 'tool_result') continue;
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          if (toolId === '' || map.has(toolId)) continue;
          map.set(toolId, event);
        }
        return map;
      }, [events]);
      const attachedSeq = useMemo(() => {
        const set = new Set();
        for (let index = 0; index < events.length; index += 1) {
          const event = events[index];
          if (event.type !== 'tool_use') continue;
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          if (toolId === '') continue;
          const result = toolResults.get(toolId);
          if (result !== undefined && Number(result.seq) > Number(event.seq)) set.add(Number(result.seq));
        }
        return set;
      }, [events, toolResults]);

      const rows = [];
      const diagnostics = [];
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        const seq = Number(event.seq);
        if (attachedSeq.has(seq)) continue;
        const key = 'c' + String(seq);
        if (event.type === 'tool_use') {
          const toolId = typeof event.toolId === 'string' ? event.toolId : '';
          rows.push(h(ToolStep, { key, event, result: toolId === '' ? null : toolResults.get(toolId), variant: 'compact' }));
        } else if (event.type === 'text') {
          rows.push(h(TextEvent, { key, event }));
        } else if (event.type === 'thinking') {
          rows.push(h(CompactThinking, { key, event }));
        } else if (event.type === 'permission') {
          // @AI-Begin Cm4fF 20261119 Claude Code
          rows.push(h(PermissionEvent, { key, event, onPermission }));
          // @AI-End Cm4fF 20261119 Claude Code
        } else if (event.type === 'init') {
          rows.push(h(CompactInit, { key, event }));
        } else if (event.type === 'status') {
          rows.push(h(StatusEvent, { key, event }));
        } else if (event.type === 'result') {
          // @AI-Begin St3hJ 20261118 Claude Code
          rows.push(h(ResultCard, { key, event, variant }));
          // @AI-End St3hJ 20261118 Claude Code
        } else if (event.type === 'error') {
          // @AI-Begin Uv7kW 20261118 Claude Code
          rows.push(h(ResultCard, { key, event, error: true, variant }));
          // @AI-End Uv7kW 20261118 Claude Code
        } else if (event.type === 'notice' && event.level === 'error') {
          rows.push(h(NoticeEvent, { key, event }));
        } else {
          diagnostics.push({ event, key });
        }
      }
      return h(Fragment, null,
        events.length === 0
          ? h('div', { className: 'cc-sideEmpty' },
            h('p', { className: 'cc-emptyTitle' }, emptyTitle),
            emptyHint === '' ? null : h('p', { className: 'cc-emptyHint' }, emptyHint))
          : rows,
        diagnostics.length === 0
          ? null
          : h('div', { className: 'cc-diag' },
            h('button', {
              type: 'button',
              className: 'cc-diagHead',
              'aria-expanded': diagOpen,
              onClick: () => setDiagOpen((current) => current !== true),
            },
              h(IconChevron, { open: diagOpen }),
              t('compact.diagnostics', { count: diagnostics.length })),
            diagOpen === true
              ? h('div', { className: 'cc-diagBody' },
                diagnostics.map((item) => {
                  if (item.event.type === 'log') return h(LogEvent, { key: item.key, event: item.event });
                  if (item.event.type === 'notice') return h(NoticeEvent, { key: item.key, event: item.event });
                  return h(UnknownEvent, { key: item.key, event: item.event });
                }))
              : null));
    }

    /**
     * 侧栏状态条：状态点 + 文案 + 运行时长 + 轮次 + 花费 + 取消。
     * @param props - `job` / `loaded` / `busy` / `onCancel`。
     * @returns 状态条元素。
     */
    function CompactStatusBar({ job, loaded, busy, onCancel }) {
      const active = job !== null && isActiveStatus(job.status) === true;
      const [, setTick] = useState(0);
      useEffect(() => {
        if (active !== true) return undefined;
        const timer = setInterval(() => setTick((value) => value + 1), 1000);
        return () => clearInterval(timer);
      }, [active, job === null ? '' : job.id]);
      const status = job === null ? '' : String(job.status);
      const dot = active === true ? ' cc-dot--on' : isBadStatus(status) === true ? ' cc-dot--err' : '';
      const text = job === null ? (loaded === true ? t('label.none') : t('label.loading')) : t(jobStatusKey(status));
      const duration = job === null ? '' : formatDuration(jobDurationMs(job));
      const turns = job === null ? 0 : Number.isFinite(Number(job.numTurns)) ? Number(job.numTurns) : 0;
      return h('div', { className: 'cc-sideStatus' },
        h('span', { className: 'cc-dot' + dot, 'aria-hidden': true }),
        h('span', { className: 'cc-sideStatusText' }, text),
        active === true && duration !== ''
          ? h('span', { className: 'cc-sideStatusMeta' }, t('compact.elapsed', { duration }))
          : null,
        h('span', { className: 'cc-sideStatusMeta' }, t('compact.turns', { count: turns })),
        job === null ? null : h('span', { className: 'cc-sideStatusMeta' }, formatCost(job.costUsd)),
        active !== true
          ? null
          : h('button', {
            type: 'button',
            className: 'cc-sideCancel',
            onClick: () => { void onCancel(); },
            disabled: busy === true,
          }, t('compact.cancel')));
    }

    /** 当前活动条：文案 + 脉冲点，进行中才显示。 */
    function ActivityBar({ events, active }) {
      const activity = deriveActivity(events, active);
      if (activity === null) return null;
      return h('div', { className: 'cc-activity' },
        h('span', { className: 'cc-activityDot' + (activity.pulse === true ? ' cc-activityDot--pulse' : ''), 'aria-hidden': true }),
        h('span', { className: 'cc-activityText' }, activity.text));
    }

    /** 任务 chips：多于一个任务才显示，点选即 pin。 */
    function JobChips({ jobs, selectedJobId, onSelect }) {
      if (jobs.length <= 1) return null;
      return h('div', { className: 'cc-chips' },
        jobs.map((job) => {
          const label = textOr(job.label, job.id);
          const active = isActiveStatus(job.status) === true;
          return h('button', {
            key: job.id,
            type: 'button',
            className: 'cc-chip' + (job.id === selectedJobId ? ' cc-chip--on' : ''),
            title: label,
            'aria-pressed': job.id === selectedJobId,
            onClick: () => onSelect(job.id),
          },
            h('span', { className: 'cc-chipDot' + (active === true ? ' cc-chipDot--on' : ''), 'aria-hidden': true }),
            h('span', { className: 'cc-chipLabel' }, truncateLabel(label, 12)));
        }));
    }
    // @AI-End Hn3cL 20261118 Claude Code

    // @AI-Begin Zg1Mx 20261214 Claude Code
    /**
     * 右侧栏底部常驻条：「权限模式」六档下拉选择器。
     * 只影响当前会话之后新启动的任务；未显式选择时回退插件配置的 permissionMode（默认 bypassPermissions）。
     *
     * @param props - `mode`（当前模式）/ `busy`（提交中）/ `disabled`（未绑定会话）/
     *   `errorText`（切换失败原因）/ `onChange`（请求切换）。
     * @returns 选择器条元素。
     */
    function ModeBar({ mode, busy, disabled, errorText, onChange }) {
      // @AI-Begin K7mQ2 20261216 Claude Code
      const current = PERMISSION_MODE_OPTIONS.some((option) => option.value === mode) ? mode : 'bypassPermissions';
      // @AI-End K7mQ2 20261216 Claude Code
      const err = typeof errorText === 'string' && errorText !== '';
      const hintKey = 'permbar.hint.' + current;
      const hint = err
        ? t('permbar.failed', { error: errorText })
        : t(hintKey) + ' ' + t('permbar.scope');
      return h('div', { className: 'cc-permbar' },
        h('div', { className: 'cc-permbarText' },
          h('span', { className: 'cc-permbarLabel' }, t('permbar.label')),
          h('span', {
            className: 'cc-permbarHint' + (err ? ' cc-permbarHint--err' : ''),
            role: 'status',
            'aria-live': 'polite',
          }, hint)),
        h('select', {
          className: 'cc-cfgSelect cc-permbarSelect',
          value: current,
          'aria-label': t('permbar.label'),
          disabled: busy === true || disabled === true,
          onChange: (event) => onChange(event.target.value),
        }, PERMISSION_MODE_OPTIONS.map((option) =>
          h('option', { key: option.value, value: option.value, title: option.value }, t(option.labelKey)))));
    }
    // @AI-End Zg1Mx 20261214 Claude Code

    // @AI-Begin Uv4mK 20261118 Claude Code
    /** 版本检查节流键：上次检查时间（ms）。 */
    const VERSION_CHECKED_KEY = 'dsh-claude-cli:version-checked-at';
    /** 版本检查忽略键：用户选择「不再提示」的版本号。 */
    const VERSION_IGNORED_KEY = 'dsh-claude-cli:version-ignored';
    /** 两次自动检查的最小间隔：6 小时。 */
    const VERSION_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
    /** 升级命令（与 Host 契约固定值一致）。 */
    const INSTALL_COMMAND = 'npm i -g @anthropic-ai/claude-code@latest';

    /**
     * 读取 localStorage；隐私模式或沙箱下可能抛错，失败当空串。
     * @param key - 存储键。
     * @returns 存储值（缺失或读取失败为空串）。
     */
    function readVersionStorage(key) {
      try {
        if (typeof window === 'undefined' || window.localStorage === undefined) return '';
        const value = window.localStorage.getItem(key);
        return typeof value === 'string' ? value : '';
      } catch {
        return '';
      }
    }

    /**
     * 写 localStorage；隐私模式或沙箱下写失败只静默，不影响面板。
     * @param key - 存储键。
     * @param value - 存储值。
     * @returns 无。
     */
    function writeVersionStorage(key, value) {
      try {
        if (typeof window === 'undefined' || window.localStorage === undefined) return;
        window.localStorage.setItem(key, value);
      } catch {
        /* 写入失败视为本次不节流，下一次挂载仍会检查 */
      }
    }

    /** 同一轮里的共享请求，避免两个挂载点重复打 `/version`。 */
    let versionRequest = null;
    /** 最近一次成功的检查结果，供 6 小时窗口内新挂载的面板复用。 */
    let lastVersionResult = null;

    /**
     * 取一次版本检查结果：已有共享请求就复用，否则发起 `GET /version`。
     * @returns 检查结果；失败返回 null（静默）。
     */
    function fetchVersionOnce() {
      if (versionRequest !== null) return versionRequest;
      versionRequest = requestJson(ROUTES + '/version', { allowFailure: true })
        .then((body) => {
          lastVersionResult = body;
          return body;
        })
        .catch(() => null)
        .finally(() => {
          versionRequest = null;
        });
      return versionRequest;
    }

    /**
     * 版本提示 hook：6 小时节流检查一次 npm 最新版，返回弹窗所需的 notice 与操作。
     * @returns notice / dismissed / dismiss / ignore / copy / reopen；
     *   `notice` 仅在确实有新版且未被忽略时非 null，`dismissed` 表示本会话已关闭弹窗。
     */
    function useVersionNotice() {
      const [notice, setNotice] = useState(null);
      const [dismissed, setDismissed] = useState(false);

      /** 把 `/version` 结果收成 notice；失败、无更新或已忽略时保持 null。 */
      useEffect(() => {
        let stopped = false;
        const apply = (body) => {
          if (stopped === true || body === null || typeof body !== 'object') return;
          if (body.hasUpdate !== true) return;
          const latest = typeof body.latest === 'string' ? body.latest : '';
          if (latest === '' || latest === readVersionStorage(VERSION_IGNORED_KEY)) return;
          setNotice({
            current: typeof body.current === 'string' ? body.current : '',
            latest,
            hasUpdate: true,
          });
        };
        const checkedAt = Number(readVersionStorage(VERSION_CHECKED_KEY));
        const fresh = Number.isFinite(checkedAt) && checkedAt > 0 && Date.now() - checkedAt >= 0
          && Date.now() - checkedAt < VERSION_CHECK_INTERVAL_MS;
        if (fresh === true) {
          // 窗口内不重复请求；复用同会话已有结果，避免另一个挂载点拿不到提示。
          if (lastVersionResult !== null) apply(lastVersionResult);
          return undefined;
        }
        void fetchVersionOnce().then((body) => {
          if (body !== null) writeVersionStorage(VERSION_CHECKED_KEY, String(Date.now()));
          apply(body);
        });
        return () => {
          stopped = true;
        };
      }, []);

      /** 关闭弹窗但保留「有新版」入口。 */
      const dismiss = useCallback(() => setDismissed(true), []);
      /** 记住忽略的版本并关闭弹窗（徽标也不再出现）。 */
      const ignore = useCallback(() => {
        if (notice !== null) writeVersionStorage(VERSION_IGNORED_KEY, notice.latest);
        setNotice(null);
        setDismissed(true);
      }, [notice]);
      /** 复制升级命令；失败返回 false，弹窗保持原按钮文案。 */
      const copy = useCallback(() => copyText(INSTALL_COMMAND), []);
      /** 从「有新版」徽标重新打开弹窗。 */
      const reopen = useCallback(() => setDismissed(false), []);

      return { notice, dismissed, dismiss, ignore, copy, reopen };
    }
    // @AI-End Uv4mK 20261118 Claude Code

    // @AI-Begin Md7pX 20261118 Claude Code
    /**
     * 新版提示弹窗：半透明遮罩 + 居中卡片，点击遮罩或按 Escape 关闭。
     * @param props - `notice` / `onClose` / `onIgnore`。
     * @returns 遮罩元素。
     */
    function VersionModal({ notice, onClose, onIgnore }) {
      const [copied, setCopied] = useState(false);
      const timerRef = useRef(null);

      /** Escape 关闭；卸载时移除监听并清掉复制文案的定时器。 */
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose();
        };
        if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);
        return () => {
          if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
          if (timerRef.current !== null) clearTimeout(timerRef.current);
        };
      }, [onClose]);

      /** 复制升级命令，成功后按钮文案 1.5 秒内显示「已复制」。 */
      const handleCopy = async () => {
        const ok = await copyText(INSTALL_COMMAND);
        if (ok !== true) return;
        setCopied(true);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, 1500);
      };

      const current = textOr(notice.current, t('version.unknown'));
      const latest = textOr(notice.latest, t('version.unknown'));

      return h('div', { className: 'cc-modal', onClick: onClose },
        h('div', {
          className: 'cc-modalCard',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('cliVersion.title'),
          onClick: (event) => { event.stopPropagation(); },
        },
          h('h2', { className: 'cc-modalTitle' }, t('cliVersion.title')),
          h('p', { className: 'cc-modalBody' }, t('version.body', { current, latest })),
          h('p', { className: 'cc-modalCmd' }, INSTALL_COMMAND),
          h('div', { className: 'cc-modalActions' },
            h('button', {
              type: 'button',
              className: 'cc-btn cc-btn--accent',
              onClick: () => { void handleCopy(); },
            }, copied === true ? t('version.copied') : t('version.copy')),
            h('button', { type: 'button', className: 'cc-btn', onClick: onClose }, t('version.later')),
            h('button', { type: 'button', className: 'cc-btn', onClick: onIgnore }, t('version.ignore')))));
    }
    // @AI-End Md7pX 20261118 Claude Code

    // @AI-Begin Ph4wV 20261119 Claude Code
    /** 已提交过决定的权限请求 id；跨侧栏/整页共享，避免重复提交。 */
    const resolvedPermissionIds = new Set();

    /**
     * 该权限请求是否已经提交过决定。
     * @param requestId - 权限请求 id。
     * @returns 是否已提交。
     */
    function isPermissionResolved(requestId) {
      return typeof requestId === 'string' && requestId !== '' && resolvedPermissionIds.has(requestId);
    }

    /**
     * 把权限请求的 input 压成单行摘要（可能是 JSON 字符串或对象）。
     * @param input - 请求输入。
     * @param max - 最大字符数，默认 120。
     * @returns 单行文本。
     */
    function permissionInputSummary(input, max) {
      let text = '';
      if (typeof input === 'string') text = input;
      else if (input !== null && input !== undefined) {
        try {
          const encoded = JSON.stringify(input);
          text = typeof encoded === 'string' ? encoded : String(input);
        } catch {
          text = String(input);
        }
      }
      const normalized = text.replace(/\s+/g, ' ').trim();
      const limit = Number.isFinite(Number(max)) ? Number(max) : 120;
      return normalized.length > limit ? normalized.slice(0, limit) + '…' : normalized;
    }

    /**
     * 权限请求的完整输入文本：JSON 字符串尽量格式化，其他原样展示。
     * @param input - 请求输入。
     * @returns 可放入 pre 的文本。
     */
    function permissionInputText(input) {
      if (typeof input === 'string') {
        try {
          const parsed = JSON.parse(input);
          if (parsed !== null && typeof parsed === 'object') return prettyJson(parsed);
        } catch {
          /* 不是合法 JSON，按原样展示 */
        }
        return input;
      }
      if (input === null || input === undefined) return '';
      return prettyJson(input);
    }

    /**
     * 秒数格式化为 `m:ss`。
     * @param seconds - 剩余秒数。
     * @returns 文本。
     */
    function formatCountdown(seconds) {
      const total = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds))) : 0;
      const minutes = Math.floor(total / 60);
      return String(minutes) + ':' + String(total - minutes * 60).padStart(2, '0');
    }

    /**
     * 从任务列表中挑一个仍在等待授权、且未过期的权限请求（多个时取最早发起的）。
     * @param jobs - `/state` 返回的任务列表。
     * @returns `{ job, pending, at }` 或 null。
     */
    function findPendingPermission(jobs) {
      const list = Array.isArray(jobs) ? jobs : [];
      const now = Date.now();
      let best = null;
      for (let index = 0; index < list.length; index += 1) {
        const job = list[index];
        const pending = job !== null && typeof job === 'object' ? job.pendingPermission : null;
        if (pending === null || typeof pending !== 'object') continue;
        if (typeof pending.requestId !== 'string' || pending.requestId === '') continue;
        const expiresAt = Number(pending.expiresAt);
        if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now) continue;
        const at = Number(pending.at);
        if (best !== null && Number.isFinite(at) && at >= best.at) continue;
        best = { job, pending, at: Number.isFinite(at) ? at : 0 };
      }
      return best;
    }
    // @AI-End Ph4wV 20261119 Claude Code

    // @AI-Begin Pu6xW 20261119 Claude Code
    /**
     * 权限请求剩余秒数：每 1000ms 刷新，到期归零，卸载时清理定时器。
     * @param expiresAt - 过期时间（epoch ms）。
     * @returns 剩余秒数（>= 0）。
     */
    function useCountdown(expiresAt) {
      const target = Number(expiresAt);
      const valid = Number.isFinite(target) && target > 0;
      const [remaining, setRemaining] = useState(() => (valid === true ? Math.max(0, Math.ceil((target - Date.now()) / 1000)) : 0));
      useEffect(() => {
        if (valid !== true) {
          setRemaining(0);
          return undefined;
        }
        setRemaining(Math.max(0, Math.ceil((target - Date.now()) / 1000)));
        const timer = setInterval(() => {
          setRemaining(Math.max(0, Math.ceil((target - Date.now()) / 1000)));
        }, 1000);
        return () => clearInterval(timer);
      }, [target, valid]);
      return remaining;
    }
    // @AI-End Pu6xW 20261119 Claude Code

    // @AI-Begin Pm8zY 20261119 Claude Code
    /**
     * 权限决定提交 hook：POST `/permission`，成功或失败后都调用 `onSettled` 刷新状态。
     * @param jobId - 默认任务 id（提交时可用 `jobId` 覆盖）。
     * @param onSettled - 提交结束后的刷新回调，通常为 `fetchState`。
     * @returns `{ busy, errorText, decide, clearError }`。
     */
    function usePermissionActions(jobId, onSettled) {
      const [busy, setBusy] = useState(false);
      const [errorText, setErrorText] = useState('');
      const settledRef = useRef(onSettled);
      settledRef.current = onSettled;

      const decide = useCallback(async (task) => {
        const request = task !== null && typeof task === 'object' ? task : {};
        const requestId = typeof request.requestId === 'string' ? request.requestId : '';
        const targetJob = typeof request.jobId === 'string' && request.jobId !== '' ? request.jobId : jobId;
        const decision = request.decision === 'deny' ? 'deny' : 'allow';
        if (requestId === '' || targetJob === '' || isPermissionResolved(requestId) === true) return false;
        resolvedPermissionIds.add(requestId);
        setBusy(true);
        setErrorText('');
        let ok = false;
        try {
          await requestJson(ROUTES + '/permission', {
            method: 'POST',
            body: { jobId: targetJob, requestId, decision },
          });
          ok = true;
        } catch (caught) {
          // 404/409/400 都带回可读中文；失败后解除锁定，允许用户重试
          resolvedPermissionIds.delete(requestId);
          setErrorText(messageOf(caught));
        } finally {
          setBusy(false);
          if (typeof settledRef.current === 'function') {
            try {
              await settledRef.current();
            } catch {
              /* 刷新失败不影响已展示的错误文案，等下一轮轮询 */
            }
          }
        }
        return ok;
      }, [jobId]);

      const clearError = useCallback(() => setErrorText(''), []);
      return { busy, errorText, decide, clearError };
    }
    // @AI-End Pm8zY 20261119 Claude Code

    // @AI-Begin Pk2yX 20261119 Claude Code
    /**
     * 待授权卡片：遮罩不响应点击，Escape/关闭按钮只隐藏，不提交决定。
     *
     * @param props - `job`（任务）/ `pending`（pendingPermission）/ `onDecide`（提交决定）/
     *   `busy` / `errorText`。
     * @returns 遮罩元素或 null。
     */
    function PendingPermissionCard({ job, pending, onDecide, busy, errorText, dock }) {
      const [hidden, setHidden] = useState(false);
      const pendingKey = pending !== null && typeof pending === 'object' && typeof pending.requestId === 'string'
        ? pending.requestId : '';
      const remaining = useCountdown(pending !== null && typeof pending === 'object' ? pending.expiresAt : 0);

      /** Escape 只隐藏卡片；卸载时移除监听。 */
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setHidden(true);
        };
        if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);
        return () => {
          if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
        };
      }, []);

      /** 新的权限请求到来时重新显示。 */
      useEffect(() => {
        setHidden(false);
      }, [pendingKey]);

      if (pending === null || typeof pending !== 'object' || hidden === true) return null;

      const jobRecord = job !== null && typeof job === 'object' ? job : null;
      const jobLabel = textOr(
        jobRecord === null ? '' : jobRecord.task,
        textOr(jobRecord === null ? '' : jobRecord.label, jobRecord === null ? '' : jobRecord.id),
      );
      const toolName = textOr(pending.toolName, t('label.unknown'));
      const inputText = permissionInputText(pending.input);
      const reason = typeof pending.reason === 'string' ? pending.reason : '';
      const late = remaining <= 0;
      const disabled = busy === true || late === true;

      /** 只有未超时且不在提交中才允许决定。 */
      const submit = (decision) => {
        if (disabled === true || typeof onDecide !== 'function') return;
        onDecide(decision);
      };

      // @AI-Begin Cd3wQ 20261119 DSH
      // 侧栏里把卡片停靠在面板底部（不遮全屏），整页视图仍走居中弹窗
      const docked = dock === true;
      return h('div', { className: docked === true ? 'cc-permDock' : 'cc-modal' },
        h('div', {
          className: docked === true ? 'cc-permCard cc-permCard--dock' : 'cc-permCard',
          role: 'dialog',
          'aria-modal': docked === true ? 'false' : 'true',
          'aria-label': t('perm.title'),
        },
          h('div', { className: 'cc-permTop' },
            h('p', { className: 'cc-permHead' }, t('perm.title')),
            h('button', {
              type: 'button',
              className: 'cc-permBtn',
              onClick: () => setHidden(true),
            }, t('perm.close'))),
          h('p', { className: 'cc-permJob' }, t('perm.job') + ' · ' + (jobLabel === '' ? t('label.unknown') : jobLabel)),
          h('p', { className: 'cc-permTool' }, toolName),
          h('p', { className: 'cc-fieldLabel' }, t('perm.input')),
          h('pre', { className: 'cc-permInput' }, inputText === '' ? t('label.none') : inputText),
          reason === '' ? null : h('p', { className: 'cc-permReason' }, t('perm.reason') + ' · ' + reason),
          h('p', { className: late === true ? 'cc-permTimer cc-permTimer--late' : 'cc-permTimer' },
            late === true ? t('perm.late') : t('perm.remaining', { time: formatCountdown(remaining) })),
          errorText === '' || errorText === undefined ? null : h('p', { className: 'cc-permError' }, errorText),
          h('div', { className: 'cc-permFoot' },
            h('button', {
              type: 'button',
              className: 'cc-permBtn cc-permBtn--deny',
              disabled,
              onClick: () => submit('deny'),
            }, busy === true ? t('perm.busy') : t('perm.deny')),
            h('button', {
              type: 'button',
              className: 'cc-permBtn cc-permBtn--allow cc-permBtn--accent',
              disabled,
              onClick: () => submit('allow'),
            }, busy === true ? t('perm.busy') : t('perm.allow')))));
      // @AI-End Cd3wQ 20261119 DSH
    }
    // @AI-End Pk2yX 20261119 Claude Code

    // @AI-Begin Yw6dF 20261118 Claude Code
    /**
     * 右侧栏面板：窄栏（320–460px）内的紧凑任务视图。
     *
     * 自带轮询（活动 900ms / 空闲 5000ms），只渲染当前选中任务；
     * 把选中 jobId 写进模块级 Map，供自动打开状态机判断是否已处理。
     *
     * @param props - 由 DSH 注入，含 `sessionId`。
     * @returns 侧栏根元素。
     */
    function SidebarBody({ sessionId }) {
      const [jobs, setJobs] = useState([]);
      const [events, setEvents] = useState([]);
      const [selectedJobId, setSelectedJobId] = useState('');
      const [loaded, setLoaded] = useState(false);
      const [errorText, setErrorText] = useState('');
      const [busy, setBusy] = useState(false);
      const [localTruncated, setLocalTruncated] = useState(false);
      const [following, setFollowing] = useState(true);
      const [newCount, setNewCount] = useState(0);
      // @AI-Begin Ah6Ny 20261214 Claude Code
      // @AI-Begin R4xN8 20261216 Claude Code
      const [permMode, setPermMode] = useState('bypassPermissions');
      // @AI-End R4xN8 20261216 Claude Code
      const [permModeBusy, setPermModeBusy] = useState(false);
      const [permModeError, setPermModeError] = useState('');
      // @AI-End Ah6Ny 20261214 Claude Code
      // @AI-Begin Sb3nQ 20261118 Claude Code
      const versionNotice = useVersionNotice();
      // @AI-End Sb3nQ 20261118 Claude Code

      const afterRef = useRef(0);
      const selectedRef = useRef('');
      const jobsRef = useRef([]);
      const eventsRef = useRef([]);
      const pinnedRef = useRef(false);
      const generationRef = useRef(0);
      const abortRef = useRef(null);
      const timerRef = useRef(null);
      const scrollRef = useRef(null);
      const seenCountRef = useRef(0);
      // @AI-Begin Bi4Pz 20261214 Claude Code
      const permModeBusyRef = useRef(false);
      // @AI-End Bi4Pz 20261214 Claude Code
      const sessionIdRef = useRef(sessionId);
      const sessionKey = typeof sessionId === 'string' ? sessionId : '';

      /** 拉一次 `/state`，收敛任务与事件。 */
      const fetchState = useCallback(async (options) => {
        const settings = options ?? {};
        const reset = settings.reset === true;
        if (abortRef.current !== null) abortRef.current.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const generation = generationRef.current;
        const after = reset === true ? 0 : afterRef.current;
        const query = new URLSearchParams();
        if (sessionKey !== '') query.set('sessionId', sessionKey);
        if (selectedRef.current !== '') query.set('jobId', selectedRef.current);
        query.set('after', String(Math.max(0, after)));
        query.set('limit', String(EVENT_LIMIT));
        try {
          const body = await requestJson(ROUTES + '/state?' + query.toString(), {
            signal: controller.signal,
            allowFailure: true,
          });
          if (controller.signal.aborted === true || generation !== generationRef.current) return;
          const bodyJobs = Array.isArray(body.jobs) ? body.jobs.filter(isJob) : [];
          const serverSelected = typeof body.selectedJobId === 'string' ? body.selectedJobId : '';
          let effectiveReset = reset;
          if (serverSelected !== selectedRef.current) {
            selectedRef.current = serverSelected;
            afterRef.current = 0;
            eventsRef.current = [];
            effectiveReset = true;
            setSelectedJobId(serverSelected);
          }
          if (serverSelected === '') selectedJobBySession.delete(sessionKey);
          else selectedJobBySession.set(sessionKey, serverSelected);
          jobsRef.current = bodyJobs;
          setJobs(bodyJobs);
          const incoming = Array.isArray(body.events) ? body.events : [];
          let merged;
          if (body.truncated === true) {
            merged = mergeEventList([], incoming, MAX_LOCAL_EVENTS).list;
            setLocalTruncated(false);
          } else if (effectiveReset === true) {
            merged = mergeEventList([], incoming, MAX_LOCAL_EVENTS).list;
          } else {
            const result = mergeEventList(eventsRef.current, incoming, MAX_LOCAL_EVENTS);
            merged = result.list;
            if (result.overflow > 0) setLocalTruncated(true);
          }
          eventsRef.current = merged;
          setEvents(merged);
          const nextValue = Number(body.next);
          afterRef.current = Number.isFinite(nextValue)
            ? Math.max(0, nextValue)
            : maxSeqOf(merged, effectiveReset === true ? 0 : after);
          setErrorText('');
          setLoaded(true);
          // @AI-Begin Cj8Qa 20261214 Claude Code
          // 以服务端为准；旧宿主未返回该字段时按默认 bypassPermissions 处理，不报错
          if (permModeBusyRef.current !== true) {
            setPermMode(typeof body.permissionMode === 'string' && body.permissionMode !== ''
              ? body.permissionMode
              // @AI-Begin P9vT3 20261216 Claude Code
              : 'bypassPermissions');
              // @AI-End P9vT3 20261216 Claude Code
          }
          // @AI-End Cj8Qa 20261214 Claude Code
        } catch (caught) {
          if (isAbortError(caught) === true || controller.signal.aborted === true) return;
          setErrorText(messageOf(caught));
        }
      }, [sessionKey]);

      /** 切换任务：重置游标并立即重拉。 */
      const switchJob = useCallback((jobId, options) => {
        const settings = options ?? {};
        if (settings.pin === true) pinnedRef.current = true;
        if (jobId === selectedRef.current) return;
        generationRef.current += 1;
        selectedRef.current = jobId;
        afterRef.current = 0;
        eventsRef.current = [];
        setEvents([]);
        setSelectedJobId(jobId);
        setLocalTruncated(false);
        selectedJobBySession.set(sessionKey, jobId);
        void fetchState({ reset: true });
      }, [fetchState, sessionKey]);

      /** 取消当前任务。 */
      const cancelCurrent = async () => {
        const target = selectedRef.current;
        if (target === '' || busy === true) return;
        setBusy(true);
        try {
          const body = await requestJson(ROUTES + '/cancel', {
            method: 'POST',
            body: { jobId: target },
            allowFailure: true,
          });
          if (body.ok !== true) throw new Error(textOr(body.error, t('error.invalidResponse')));
          await fetchState({ reset: true });
        } catch (caught) {
          setErrorText(messageOf(caught));
        } finally {
          setBusy(false);
        }
      };

      // @AI-Begin Dk2Rb 20261214 Claude Code
      /** 切换会话权限模式：只影响本会话之后新启动的任务。 */
      const changePermissionMode = useCallback(async (next) => {
        if (sessionKey === '') return;
        permModeBusyRef.current = true;
        setPermModeBusy(true);
        try {
          const body = await requestJson(ROUTES + '/permission-mode', {
            method: 'POST',
            body: { sessionId: sessionKey, permissionMode: next },
            allowFailure: true,
          });
          if (body.ok !== true) throw new Error(textOr(body.error, t('error.invalidResponse')));
          setPermMode(next);
          setPermModeError('');
        } catch (caught) {
          setPermModeError(messageOf(caught));
        } finally {
          permModeBusyRef.current = false;
          setPermModeBusy(false);
          void fetchState({ reset: true });
        }
      }, [fetchState, sessionKey]);
      // @AI-End Dk2Rb 20261214 Claude Code

      // @AI-Begin Sp8hH 20261119 Claude Code
      /** 当前等待授权的任务请求；多个时取最早发起的一个。 */
      const pendingEntry = useMemo(() => findPendingPermission(jobs), [jobs]);
      // @AI-End Sp8hH 20261119 Claude Code
      // @AI-Begin Sh1jJ 20261119 Claude Code
      const permissionActions = usePermissionActions(
        pendingEntry === null ? '' : pendingEntry.job.id,
        () => { void fetchState({ reset: true }); },
      );
      // @AI-End Sh1jJ 20261119 Claude Code

      /** 会话切换：整体重置。 */
      useEffect(() => {
        if (sessionIdRef.current === sessionId) return;
        sessionIdRef.current = sessionId;
        generationRef.current += 1;
        selectedRef.current = '';
        afterRef.current = 0;
        eventsRef.current = [];
        jobsRef.current = [];
        pinnedRef.current = false;
        seenCountRef.current = 0;
        setEvents([]);
        setSelectedJobId('');
        setJobs([]);
        setLoaded(false);
        setErrorText('');
        setFollowing(true);
        setNewCount(0);
        // @AI-Begin El7Sc 20261214 Claude Code
        // 会话切换：权限模式三态复位为默认 bypassPermissions，等服务端下一次 /state 再校正
        // @AI-Begin W2hL6 20261216 Claude Code
        setPermMode('bypassPermissions');
        // @AI-End W2hL6 20261216 Claude Code
        setPermModeBusy(false);
        setPermModeError('');
        permModeBusyRef.current = false;
        // @AI-End El7Sc 20261214 Claude Code
      }, [sessionId]);

      /** 轮询主循环：活动 900ms / 空闲 5000ms；页面隐藏时暂停，恢复可见立刻拉一次。 */
      useEffect(() => {
        let stopped = false;

        function queue() {
          if (stopped === true) return;
          if (timerRef.current !== null) clearTimeout(timerRef.current);
          const active = jobsRef.current.some((job) => isActiveStatus(job.status) === true);
          timerRef.current = setTimeout(() => { void run(); }, active === true ? DEFAULT_POLL_MS : IDLE_POLL_MS);
        }

        async function run() {
          if (stopped === true) return;
          if (typeof document !== 'undefined' && document.hidden === true) {
            queue();
            return;
          }
          await fetchState();
          queue();
        }

        function onVisibilityChange() {
          if (stopped === true) return;
          if (typeof document === 'undefined' || document.hidden === true) return;
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          void run();
        }

        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
        void run();
        return () => {
          stopped = true;
          if (timerRef.current !== null) clearTimeout(timerRef.current);
          timerRef.current = null;
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
          if (abortRef.current !== null) abortRef.current.abort();
          abortRef.current = null;
        };
      }, [fetchState]);

      /** 未手动选择时自动跟到最新启动的进行中任务。 */
      useEffect(() => {
        if (loaded !== true || pinnedRef.current === true || jobs.length === 0) return;
        const newest = jobs[0];
        if (newest.id === selectedRef.current) return;
        if (isActiveStatus(newest.status) !== true) return;
        const current = jobs.find((job) => job.id === selectedRef.current);
        if (current !== undefined && isActiveStatus(current.status) === true) return;
        switchJob(newest.id, { pin: false });
      }, [jobs, loaded, switchJob]);

      /** 切换任务时恢复跟随并贴底。 */
      useEffect(() => {
        seenCountRef.current = events.length;
        setFollowing(true);
        setNewCount(0);
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      }, [selectedJobId]);

      /** 跟随态贴底；暂停态累计新事件数。 */
      useEffect(() => {
        const delta = events.length - seenCountRef.current;
        seenCountRef.current = events.length;
        if (following === true) {
          const node = scrollRef.current;
          if (node !== null) node.scrollTop = node.scrollHeight;
          if (delta > 0) setNewCount(0);
        } else if (delta > 0) {
          setNewCount((value) => value + delta);
        }
      }, [events, following]);

      /** 距底超过阈值即暂停跟随。 */
      const handleScroll = () => {
        const node = scrollRef.current;
        if (node === null) return;
        const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
        setFollowing(distance <= FOLLOW_THRESHOLD_PX);
      };

      /** 回到最新：恢复跟随并贴底。 */
      const backToLatest = () => {
        setFollowing(true);
        setNewCount(0);
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      };

      const selectedJob = jobs.find((job) => job.id === selectedJobId) ?? null;
      const active = selectedJob !== null && isActiveStatus(selectedJob.status) === true;
      const emptyTitle = jobs.length === 0
        ? t('empty.title')
        : selectedJob === null
          ? t('compact.selectJob')
          : events.length === 0 && active === true ? t('compact.starting') : t('empty.noEvents');
      const emptyHint = jobs.length === 0 ? t('empty.hint') : '';
      // @AI-Begin Sd7nR 20261118 Claude Code
      const versionBadge = versionNotice.notice !== null && versionNotice.dismissed === true
        ? h('button', {
          type: 'button',
          className: 'cc-btn cc-versionBadge',
          onClick: versionNotice.reopen,
        }, t('version.badge', { latest: versionNotice.notice.latest }))
        : null;
      // @AI-End Sd7nR 20261118 Claude Code

      return h('div', { className: 'cc-root cc-side' },
        h(CompactStatusBar, {
          job: selectedJob,
          loaded,
          busy,
          onCancel: () => { void cancelCurrent(); },
        }),
        // @AI-Begin Sf2mT 20261118 Claude Code
        versionBadge,
        // @AI-End Sf2mT 20261118 Claude Code
        h(ActivityBar, { events, active }),
        h(JobChips, { jobs, selectedJobId, onSelect: (jobId) => switchJob(jobId, { pin: true }) }),
        errorText !== '' && loaded !== true
          ? h('div', { className: 'cc-sideError' },
            h('p', { className: 'cc-errorStateText' }, errorText),
            h('button', {
              type: 'button',
              className: 'cc-btn cc-btn--accent',
              onClick: () => { void fetchState(); },
            }, t('action.retry')))
          : h('div', { className: 'cc-sideView' },
            h('div', { className: 'cc-sideScroll', ref: scrollRef, onScroll: handleScroll },
              h('div', { className: 'cc-sideInner' },
                localTruncated === true
                  ? h('p', { className: 'cc-sideNote' }, t('notice.localTruncated'))
                  : null,
                errorText !== ''
                  ? h('p', { className: 'cc-sideNote cc-sideNote--err' }, errorText)
                  : null,
                // @AI-Begin Qr9cF 20261118 Claude Code
                // @AI-Begin St5mM 20261119 Claude Code
                h(CompactTimeline, { events, emptyTitle, emptyHint, variant: 'compact', onPermission: permissionActions.decide }))),
                // @AI-End St5mM 20261119 Claude Code
                // @AI-End Qr9cF 20261118 Claude Code
            following === true
              ? null
              : h('button', {
                type: 'button',
                className: 'cc-sideToLatest',
                onClick: backToLatest,
              },
                h(IconArrowDown, null),
                t('compact.newEvents', { count: newCount }))),
        // @AI-Begin Sh9qW 20261118 Claude Code
        versionNotice.notice !== null && versionNotice.dismissed !== true
          ? h(VersionModal, {
            notice: versionNotice.notice,
            onClose: versionNotice.dismiss,
            onIgnore: versionNotice.ignore,
          })
          : null,
        // @AI-End Sh9qW 20261118 Claude Code
        // @AI-Begin Nq7tR 20261119 Claude Code
        pendingEntry === null
          ? null
          : h(PendingPermissionCard, {
            job: pendingEntry.job,
            pending: pendingEntry.pending,
            onDecide: (decision) => {
              void permissionActions.decide({
                jobId: pendingEntry.job.id,
                requestId: pendingEntry.pending.requestId,
                decision,
              });
            },
            busy: permissionActions.busy,
            errorText: permissionActions.errorText,
            // @AI-Begin Dk5rT 20261119 DSH
            dock: true,
            // @AI-End Dk5rT 20261119 DSH
            // @AI-Begin Fm3Td 20261214 Claude Code
          }),
        h(ModeBar, {
          mode: permMode,
          busy: permModeBusy,
          disabled: sessionKey === '',
          errorText: permModeError,
          onChange: (next) => { void changePermissionMode(next); },
        }));
        // @AI-End Fm3Td 20261214 Claude Code
        // @AI-End Nq7tR 20261119 Claude Code
    }
    // @AI-End Yw6dF 20261118 Claude Code


    // @AI-Begin Qa9dN 20261113 DSH
    /**
     * 「Claude Code」会话页视图：轮询任务与事件，渲染头部 + 任务列表 + 事件流。
     * @param props - `sessionId`（DSH 会话 id，可能为 undefined）。
     * @returns 面板根元素。
     */
    function ClaudeCliView({ sessionId }) {
      const [health, setHealth] = useState(null);
      const [healthError, setHealthError] = useState('');
      const [jobs, setJobs] = useState([]);
      const [events, setEvents] = useState([]);
      const [selectedJobId, setSelectedJobId] = useState('');
      const [notice, setNotice] = useState(null);
      const [errorText, setErrorText] = useState('');
      const [busy, setBusy] = useState('');
      const [loaded, setLoaded] = useState(false);
      const [localTruncated, setLocalTruncated] = useState(false);
      // @AI-Begin Cv9rT 20261118 Claude Code
      const versionNotice = useVersionNotice();
      // @AI-End Cv9rT 20261118 Claude Code

      /** 已确认的 `after`（上次响应的 next）。 */
      const afterRef = useRef(0);
      /** 当前选中的任务 id（ref 版，避免轮询闭包读到旧值）。 */
      const selectedRef = useRef('');
      /** 任务列表快照，用于计算下一轮轮询间隔。 */
      const jobsRef = useRef([]);
      /** 本地事件快照，供增量合并。 */
      const eventsRef = useRef([]);
      /** 用户是否手动选择过任务；手动选择后不再自动切到新任务。 */
      const pinnedRef = useRef(false);
      /** 最近一次自动切换的目标，避免同一目标反复触发。 */
      const autoSwitchRef = useRef('');
      /** 切换任务时自增，丢弃旧请求的响应。 */
      const generationRef = useRef(0);
      /** 当前请求的取消句柄。 */
      const abortRef = useRef(null);
      /** 轮询定时器。 */
      const timerRef = useRef(null);
      /** 提示自动消失定时器。 */
      const noticeTimerRef = useRef(null);
      /** 每轮轮询计数（health 降频用）。 */
      const pollTickRef = useRef(0);
      /** 当前轮询间隔（来自 /health 的 config.pollMs）。 */
      const pollMsRef = useRef(DEFAULT_POLL_MS);
      /** 已生效的 sessionId，用于识别切换会话。 */
      const sessionIdRef = useRef(sessionId);

      /** 清掉临时提示。 */
      const clearNotice = useCallback(() => {
        if (noticeTimerRef.current !== null) {
          clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = null;
        }
        setNotice(null);
      }, []);

      /**
       * 显示临时提示（默认 4s 自动消失）。
       * @param text - 文案。
       * @param options - `tone`（info/error）/ `ms`。
       * @returns 无。
       */
      const showNotice = useCallback((text, options) => {
        const settings = options ?? {};
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        setNotice({ text, tone: settings.tone === 'error' ? 'error' : 'info' });
        noticeTimerRef.current = setTimeout(() => {
          noticeTimerRef.current = null;
          setNotice(null);
        }, Number.isFinite(Number(settings.ms)) ? Number(settings.ms) : NOTICE_MS);
      }, []);

      /**
       * 拉一次 `/state`（增量或重置），把任务、事件、游标一次性收敛到组件状态。
       * @param options - `reset`（是否从 after=0 重拉）。
       * @returns Promise，失败时写入错误态。
       */
      const fetchState = useCallback(async (options) => {
        const settings = options ?? {};
        const reset = settings.reset === true;
        if (abortRef.current !== null) abortRef.current.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const generation = generationRef.current;
        const jobId = selectedRef.current;
        const after = reset === true ? 0 : afterRef.current;
        const query = new URLSearchParams();
        if (typeof sessionId === 'string' && sessionId.trim() !== '') query.set('sessionId', sessionId.trim());
        if (jobId !== '') query.set('jobId', jobId);
        query.set('after', String(Math.max(0, after)));
        query.set('limit', String(EVENT_LIMIT));
        try {
          const body = await requestJson(ROUTES + '/state?' + query.toString(), {
            signal: controller.signal,
            allowFailure: true,
          });
          if (controller.signal.aborted === true || generation !== generationRef.current) return;
          const bodyJobs = Array.isArray(body.jobs) ? body.jobs.filter(isJob) : [];
          const serverSelected = typeof body.selectedJobId === 'string' ? body.selectedJobId : '';
          let effectiveReset = reset;
          if (serverSelected !== selectedRef.current) {
            selectedRef.current = serverSelected;
            afterRef.current = 0;
            eventsRef.current = [];
            effectiveReset = true;
            setSelectedJobId(serverSelected);
          }
          jobsRef.current = bodyJobs;
          setJobs(bodyJobs);
          const incoming = Array.isArray(body.events) ? body.events : [];
          let merged;
          if (body.truncated === true) {
            merged = mergeEventList([], incoming, MAX_LOCAL_EVENTS).list;
            showNotice(t('notice.eventReset'), { ms: 5000 });
            setLocalTruncated(false);
          } else if (effectiveReset === true) {
            merged = mergeEventList([], incoming, MAX_LOCAL_EVENTS).list;
          } else {
            const result = mergeEventList(eventsRef.current, incoming, MAX_LOCAL_EVENTS);
            merged = result.list;
            if (result.overflow > 0) setLocalTruncated(true);
          }
          eventsRef.current = merged;
          setEvents(merged);
          const nextValue = Number(body.next);
          afterRef.current = Number.isFinite(nextValue)
            ? Math.max(0, nextValue)
            : maxSeqOf(merged, effectiveReset === true ? 0 : after);
          setErrorText('');
          setLoaded(true);
        } catch (caught) {
          if (isAbortError(caught) === true || controller.signal.aborted === true) return;
          setErrorText(messageOf(caught));
        }
      }, [sessionId, showNotice]);

      // @AI-Begin Wm4pV 20261119 Claude Code
      /** 当前等待授权的任务请求；整页视图与侧栏保持一致的取用规则。 */
      const pendingEntry = useMemo(() => findPendingPermission(jobs), [jobs]);
      /** 决定提交成功后重置拉取，尽快刷新待授权卡片。 */
      const permissionActions = usePermissionActions(
        pendingEntry === null ? '' : pendingEntry.job.id,
        () => { void fetchState({ reset: true }); },
      );
      // @AI-End Wm4pV 20261119 Claude Code

      /**
       * 拉一次 `/health`：更新 Claude 状态并同步轮询间隔。
       * @returns Promise。
       */
      const fetchHealth = useCallback(async () => {
        try {
          const body = await requestJson(ROUTES + '/health', { allowFailure: true });
          setHealth(body);
          setHealthError('');
          const candidate = Number(body.config !== null && typeof body.config === 'object' ? body.config.pollMs : NaN);
          if (Number.isFinite(candidate) && candidate > 0) {
            pollMsRef.current = Math.min(10000, Math.max(300, candidate));
          }
        } catch (caught) {
          if (isAbortError(caught) === true) return;
          setHealthError(messageOf(caught));
        }
      }, []);

      /**
       * 切换选中任务：重置游标与事件，立即重拉。
       * @param jobId - 目标任务 id。
       * @param options - `pin`：是否视为用户手动选择。
       * @returns 无。
       */
      const switchJob = useCallback((jobId, options) => {
        const settings = options ?? {};
        if (settings.pin === true) pinnedRef.current = true;
        if (jobId === selectedRef.current) return;
        generationRef.current += 1;
        selectedRef.current = jobId;
        afterRef.current = 0;
        eventsRef.current = [];
        setEvents([]);
        setSelectedJobId(jobId);
        setLocalTruncated(false);
        clearNotice();
        void fetchState({ reset: true });
      }, [clearNotice, fetchState]);

      /** sessionId 变化时整体重置，避免把上一个会话的任务/事件带过来。 */
      useEffect(() => {
        if (sessionIdRef.current === sessionId) return;
        sessionIdRef.current = sessionId;
        generationRef.current += 1;
        selectedRef.current = '';
        afterRef.current = 0;
        eventsRef.current = [];
        jobsRef.current = [];
        pinnedRef.current = false;
        autoSwitchRef.current = '';
        setEvents([]);
        setSelectedJobId('');
        setJobs([]);
        setLoaded(false);
        setErrorText('');
      }, [sessionId]);

      /**
       * 轮询主循环：进行中 900ms（health.config.pollMs），空闲 5000ms；
       * document.hidden 时跳过请求，恢复可见立刻拉一次。
       */
      useEffect(() => {
        let stopped = false;

        /** 排下一轮；清理旧定时器，保证任何时刻只有一个挂起定时器。 */
        function queue(delayOverride) {
          if (stopped === true) return;
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          const active = jobsRef.current.some((job) => isActiveStatus(job.status));
          const delay = Number.isFinite(Number(delayOverride))
            ? Number(delayOverride)
            : active === true ? pollMsRef.current : IDLE_POLL_MS;
          timerRef.current = setTimeout(run, delay);
        }

        /** 一次轮询：health 降频，state 每轮都拉。 */
        async function run() {
          if (stopped === true) return;
          if (typeof document !== 'undefined' && document.hidden === true) {
            queue(1000);
            return;
          }
          pollTickRef.current += 1;
          try {
            if (pollTickRef.current === 1 || pollTickRef.current % HEALTH_EVERY === 0) await fetchHealth();
            await fetchState();
          } finally {
            queue();
          }
        }

        /** 页面恢复可见：取消等待，立刻拉一次。 */
        function onVisibilityChange() {
          if (typeof document === 'undefined' || document.hidden === true) return;
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          void run();
        }

        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
        void run();

        return () => {
          stopped = true;
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
          if (abortRef.current !== null) {
            abortRef.current.abort();
            abortRef.current = null;
          }
        };
      }, [fetchHealth, fetchState]);

      /** 首个任务/新任务：未手动选择时，自动跟到最新启动的进行中任务。 */
      useEffect(() => {
        if (loaded !== true || pinnedRef.current === true) return;
        if (jobs.length === 0) return;
        const newest = jobs[0];
        if (newest.id === selectedRef.current) return;
        if (isActiveStatus(newest.status) !== true) return;
        const current = jobs.find((job) => job.id === selectedRef.current);
        if (current !== undefined && isActiveStatus(current.status) === true) return;
        if (autoSwitchRef.current === newest.id) return;
        autoSwitchRef.current = newest.id;
        switchJob(newest.id, { pin: false });
      }, [jobs, loaded, switchJob]);

      /** 卸载时清掉提示定时器与请求。 */
      useEffect(() => () => {
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        if (abortRef.current !== null) abortRef.current.abort();
      }, []);

      /** 重新探测 claude 可执行文件。 */
      const detect = async () => {
        if (busy !== '') return;
        setBusy('detect');
        try {
          const body = await requestJson(ROUTES + '/detect', { method: 'POST', body: {}, allowFailure: true });
          const claude = body.claude !== null && typeof body.claude === 'object'
            ? body.claude
            : typeof body.found === 'boolean' ? body : null;
          if (claude === null) throw new Error(t('error.invalidResponse'));
          setHealth((current) => ({
            ...(current !== null && typeof current === 'object' ? current : {}),
            now: Date.now(),
            claude,
          }));
          setHealthError('');
          if (claude.found === true) {
            const detail = [claude.version, claude.path].filter((value) => typeof value === 'string' && value !== '').join(' · ');
            showNotice(t('notice.detected', { detail: detail === '' ? t('label.none') : detail }));
          } else {
            showNotice(t('notice.detectedMissing', { detail: textOr(claude.error, t('label.unknown')) }), { tone: 'error', ms: 6000 });
          }
          await fetchState();
        } catch (caught) {
          showNotice(messageOf(caught), { tone: 'error', ms: 6000 });
        } finally {
          setBusy('');
        }
      };

      /** 取消选中任务：成功后立刻刷新。 */
      const cancelCurrent = async () => {
        if (busy !== '') return;
        const target = selectedRef.current;
        if (target === '') return;
        setBusy('cancel');
        try {
          const body = await requestJson(ROUTES + '/cancel', {
            method: 'POST',
            body: { jobId: target },
            allowFailure: true,
          });
          if (body.ok !== true) throw new Error(textOr(body.error, t('error.invalidResponse')));
          if (body.cancelled === true) showNotice(t('notice.cancelled'));
          await fetchState({ reset: true });
        } catch (caught) {
          showNotice(messageOf(caught), { tone: 'error', ms: 6000 });
        } finally {
          setBusy('');
        }
      };

      /**
       * 复制 session id：优先 Clipboard API，失败降级到 execCommand，仍失败给可见提示。
       * @param value - 会话 id。
       * @returns Promise。
       */
      const copySession = async (value) => {
        if (typeof value !== 'string' || value === '') return;
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined
            && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(value);
            showNotice(t('notice.copied'));
            return;
          }
          if (legacyCopy(value) === true) {
            showNotice(t('notice.copied'));
            return;
          }
          showNotice(t('notice.copyFailed'), { tone: 'error', ms: 6000 });
        } catch {
          if (legacyCopy(value) === true) showNotice(t('notice.copied'));
          else showNotice(t('notice.copyFailed'), { tone: 'error', ms: 6000 });
        }
      };

      /** 手动重试：清错误态并立即拉一次。 */
      const retry = async () => {
        setErrorText('');
        await fetchState();
      };
      // @AI-End Qa9dN 20261113 DSH

      // @AI-Begin Rb5tP 20261113 DSH
      const selectedJob = useMemo(
        () => jobs.find((job) => job.id === selectedJobId) ?? null,
        [jobs, selectedJobId],
      );
      const runningCount = jobs.filter((job) => isActiveStatus(job.status)).length;
      const canCancel = selectedJob !== null && isActiveStatus(selectedJob.status) === true;
      const claude = health !== null && typeof health === 'object'
        && health.claude !== null && typeof health.claude === 'object' ? health.claude : null;
      const claudeFound = claude !== null && claude.found === true;
      const claudeError = claude !== null && typeof claude.error === 'string' ? claude.error : '';
      const pillText = health === null
        ? t('header.checking')
        : claudeFound === true
          ? runningCount > 0 ? t('header.running', { count: runningCount }) : t('header.idle')
          : t('header.missing');
      const pillDotClass = claudeFound === true
        ? runningCount > 0 ? ' cc-dot--on' : ''
        : health === null ? '' : ' cc-dot--err';
      const version = claude !== null && typeof claude.version === 'string' ? claude.version : '';
      const headMeta = claudeFound === true
        ? version
        : claudeError !== '' ? claudeError : healthError !== '' ? t('header.healthError') : '';
      const headMetaError = claudeFound !== true && (claudeError !== '' || healthError !== '');
      const sessionValue = selectedJob !== null && typeof selectedJob.claudeSessionId === 'string'
        ? selectedJob.claudeSessionId : '';
      const toolbarText = selectedJob === null
        ? loaded === true ? t('empty.select') : t('label.loading')
        : t('label.eventCount', { count: events.length });

      // @AI-Begin Ys7kD 20261118 Claude Code
      /** 宿主提供右侧栏且有会话 id 时，整页头部才显示「在右侧栏打开」。 */
      const canOpenSidebar = hostCtx !== null && hostCtx.sidebarRight !== undefined && hostCtx.sidebarRight !== null
        && typeof hostCtx.sidebarRight.openTabIn === 'function'
        && typeof sessionId === 'string' && sessionId !== '';
      /** 显式把当前会话的侧栏面板打开；失败只告警，不影响整页视图。 */
      const openInSidebar = () => {
        if (canOpenSidebar !== true) return;
        try {
          hostCtx.sidebarRight.openTabIn(sessionId, SIDEBAR_KIND);
        } catch (caught) {
          try {
            console.warn('[dsh-claude-cli] open sidebar failed', caught);
          } catch {
            /* 宿主可能禁用了 console */
          }
        }
      };
      // @AI-End Ys7kD 20261118 Claude Code

      /** 顶部错误态（首次加载失败时占据整个右栏，禁止空白页）。 */
      const renderErrorState = () => h('div', { className: 'cc-errorState' },
        h('p', { className: 'cc-errorStateTitle' }, t('error.title')),
        h('p', { className: 'cc-errorStateText' }, errorText),
        h('button', {
          type: 'button',
          className: 'cc-btn cc-btn--accent',
          onClick: () => { void retry(); },
        }, t('action.retry')));

      const emptyTitle = jobs.length === 0
        ? t('empty.title')
        : selectedJobId === '' ? t('empty.select') : t('empty.noEvents');
      const emptyHint = jobs.length === 0 ? t('empty.hint') : '';
      // @AI-Begin Cw4nP 20261118 Claude Code
      const versionBadge = versionNotice.notice !== null && versionNotice.dismissed === true
        ? h('button', {
          type: 'button',
          className: 'cc-btn cc-versionBadge',
          onClick: versionNotice.reopen,
        }, t('version.badge', { latest: versionNotice.notice.latest }))
        : null;
      // @AI-End Cw4nP 20261118 Claude Code

      return h('div', { className: 'cc-root' },
        h('header', { className: 'cc-head' },
          h('div', { className: 'cc-headMain' },
            h('h1', { className: 'cc-title' }, t('view.label')),
            h('span', { className: 'cc-pill' },
              h('span', { className: 'cc-dot' + pillDotClass, 'aria-hidden': true }),
              pillText),
            headMeta === '' ? null : h('span', { className: 'cc-headMeta' + (headMetaError === true ? ' cc-headMeta--err' : '') }, headMeta)),
            // @AI-Begin Cy8mQ 20261118 Claude Code
            versionBadge,
            // @AI-End Cy8mQ 20261118 Claude Code
          h('div', { className: 'cc-headActions' },
            h('button', {
              type: 'button',
              className: 'cc-btn',
              onClick: () => { void detect(); },
              disabled: busy !== '',
            },
              h(IconRefresh, null),
              t('action.detect')),
            // @AI-Begin Wq4nH 20261118 Claude Code
            canOpenSidebar === true
              ? h('button', {
                type: 'button',
                className: 'cc-btn',
                onClick: openInSidebar,
              }, t('page.openSidebar'))
              : null,
            // @AI-End Wq4nH 20261118 Claude Code
            h('button', {
              type: 'button',
              className: 'cc-btn',
              onClick: () => { void cancelCurrent(); },
              disabled: busy !== '' || canCancel !== true,
            },
              h(IconStop, null),
              t('action.cancel')))),
        errorText !== '' && loaded === true
          ? h('div', { className: 'cc-banner' },
            h('div', { className: 'cc-error', role: 'alert' },
              h('p', { className: 'cc-errorText' }, errorText),
              h('div', { className: 'cc-errorActions' },
                h('button', {
                  type: 'button',
                  className: 'cc-btn',
                  onClick: () => { void retry(); },
                }, t('action.retry')))))
          : null,
        notice === null
          ? null
          : h('div', { className: 'cc-banner' },
            h('div', { className: 'cc-notice' + (notice.tone === 'error' ? ' cc-notice--error' : ''), role: 'status' }, notice.text)),
        localTruncated === true
          ? h('div', { className: 'cc-banner' },
            h('div', { className: 'cc-notice' }, t('notice.localTruncated')))
          : null,
        errorText !== '' && loaded !== true
          ? renderErrorState()
          : h('div', { className: 'cc-body' },
            h(JobList, { jobs, selectedJobId, sessionId, onSelect: (jobId) => switchJob(jobId, { pin: true }) }),
            h('section', { className: 'cc-streamWrap' },
              h('div', { className: 'cc-toolbar' },
                h('div', { className: 'cc-toolbarMain' },
                  sessionValue === ''
                    ? h('span', { className: 'cc-toolbarText' },
                      selectedJob === null ? toolbarText : textOr(selectedJob.label, selectedJob.id))
                    : h('span', { className: 'cc-session' },
                      h('span', { className: 'cc-toolbarText' }, t('label.session') + ' '),
                      h('span', { className: 'cc-code', title: sessionValue }, sessionValue),
                      h('button', {
                        type: 'button',
                        className: 'cc-iconBtn',
                        title: t('action.copySession'),
                        'aria-label': t('action.copySession'),
                        onClick: () => { void copySession(sessionValue); },
                      }, h(IconCopy, null)))),
                selectedJob === null
                  ? null
                  : h('span', { className: 'cc-toolbarMeta' }, toolbarText)),
              h(EventStream, {
                events,
                resetKey: selectedJobId,
                emptyTitle,
                emptyHint,
                // @AI-Begin Ka9sJ 20261119 Claude Code
                onPermission: permissionActions.decide,
                // @AI-End Ka9sJ 20261119 Claude Code
              }))),
        // @AI-Begin Cz2kR 20261118 Claude Code
        versionNotice.notice !== null && versionNotice.dismissed !== true
          ? h(VersionModal, {
            notice: versionNotice.notice,
            onClose: versionNotice.dismiss,
            onIgnore: versionNotice.ignore,
          })
          : null,
        // @AI-End Cz2kR 20261118 Claude Code
        // @AI-Begin Rt6bY 20261119 Claude Code
        pendingEntry === null
          ? null
          : h(PendingPermissionCard, {
            job: pendingEntry.job,
            pending: pendingEntry.pending,
            onDecide: (decision) => {
              void permissionActions.decide({
                jobId: pendingEntry.job.id,
                requestId: pendingEntry.pending.requestId,
                decision,
              });
            },
            busy: permissionActions.busy,
            errorText: permissionActions.errorText,
          }));
        // @AI-End Rt6bY 20261119 Claude Code
    }
    // @AI-End Rb5tP 20261113 DSH

    // @AI-Begin Ju2qX 20261118 Claude Code
    /** 各会话面板当前选中的任务 id，供自动打开逻辑维护 handled。 */
    const selectedJobBySession = new Map();
    /** 各会话的自动打开 props：同一 session 必须返回同一对象，避免重复注册。 */
    const autoOpenPropsBySession = new Map();

    // @AI-Begin Mv9cQ 20261118 Claude Code
    /** 宿主根上下文：供整页视图的「在右侧栏打开」按钮显式调用 `openTabIn`。 */
    let hostCtx = null;
    // @AI-End Mv9cQ 20261118 Claude Code

    /**
     * 取（或创建）某会话的自动打开 props。
     * @param ctx - Client 根上下文。
     * @param sessionId - DSH 会话 id。
     * @returns `{ start }`，`start` 返回清理函数。
     */
    function autoOpenPropsFor(ctx, sessionId) {
      const key = typeof sessionId === 'string' ? sessionId : '';
      const existing = autoOpenPropsBySession.get(key);
      if (existing !== undefined) return existing;
      const handle = { start: () => startAutoOpen(ctx, key) };
      autoOpenPropsBySession.set(key, handle);
      return handle;
    }

    /**
     * 自动打开状态机：发现新的进行中任务且右栏还没有本插件面板时 `openTabIn`。
     *
     * 规则：同一 job 只尝试一次（`handled`）；已有面板或面板已选中该 job 时不再打开；
     * 手动关闭面板后同一 job 不重开；只有新 job id 才会再次自动打开。
     *
     * @param ctx - Client 根上下文。
     * @param sessionId - DSH 会话 id。
     * @returns 清理函数。
     */
    function startAutoOpen(ctx, sessionId) {
      // 没有会话 id 时无法定位右栏，直接不轮询
      if (sessionId === '') return () => {};
      // @AI-Begin Tn6wB 20261118 Claude Code
      // 宿主未提供 sidebarRight 时同样无法定位右栏，静默不轮询
      if (ctx.sidebarRight === undefined || ctx.sidebarRight === null
        || typeof ctx.sidebarRight.openTabIn !== 'function'
        || typeof ctx.sidebarRight.tabsIn !== 'function') return () => {};
      // @AI-End Tn6wB 20261118 Claude Code
      const handled = new Set();
      let stopped = false;
      let timer = null;
      let retryTimer = null;
      let lastActiveAt = 0;
      // @AI-Begin Wx2mP 20261118 Claude Code
      let lastActiveId = ''; // 最近一次探测到的进行中 job id
      // @AI-End Wx2mP 20261118 Claude Code
      let warned = false;

      /** 只在首次失败时告警一次，避免刷屏。 */
      function warn(caught) {
        if (warned === true) return;
        warned = true;
        try {
          console.warn('[dsh-claude-cli] auto open failed', caught);
        } catch {
          /* 宿主可能禁用了 console */
        }
      }

      /** 右栏是否已有本插件的面板。 */
      function hasTab() {
        try {
          const tabs = ctx.sidebarRight.tabsIn(sessionId);
          return Array.isArray(tabs) === true && tabs.some((tab) => tab !== null && typeof tab === 'object' && tab.kind === SIDEBAR_KIND);
        } catch (caught) {
          warn(caught);
          return false;
        }
      }

      /** 排下一轮；任何时刻只保留一个挂起定时器。 */
      function schedule(delay) {
        if (stopped === true) return;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        timer = setTimeout(() => {
          timer = null;
          void tick();
        }, delay);
      }

      // @AI-Begin De8rU 20261118 Claude Code
      /**
       * 打开后确认：3 秒仍无面板则重试，最多 {@link AUTO_OPEN_RETRY_MAX} 次。
       * 重试重新走完整的 `tick()`（含 `hasTab()` 判断与状态探测）而不是直接 `openTabIn`：
       * 任务可能在这 3 秒内已经结束，重新探测可避免为已结束的任务弹面板；面板已出现时也不会抢占焦点。
       */
      // @AI-End De8rU 20261118 Claude Code
      function scheduleRetry(attempt) {
        if (stopped === true) return;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (stopped === true || hasTab() === true) return;
          // @AI-Begin Fg1sV 20261118 Claude Code
          void tick();
          // @AI-End Fg1sV 20261118 Claude Code
          // @AI-Begin Hj5tW 20261118 Claude Code
          if (attempt + 1 < AUTO_OPEN_RETRY_MAX) scheduleRetry(attempt + 1);
          // @AI-End Hj5tW 20261118 Claude Code
        }, AUTO_OPEN_RETRY_MS);
      }

      /** 页面恢复可见：取消等待并立刻跑一次。 */
      function onVisibilityChange() {
        if (stopped === true) return;
        if (typeof document === 'undefined' || document.hidden === true) return;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        void tick();
      }

      /** 一次探测：读最新任务，按状态机决定是否打开面板。 */
      async function tick() {
        if (stopped === true) return;
        if (typeof document !== 'undefined' && document.hidden === true) return;
        let activeJob = null;
        // @AI-Begin Hp8kL 20261119 Claude Code
        /** 本轮的待授权请求；面板已打开时也要探测，用于提示与自动打开。 */
        let pendingEntry = null;
        // @AI-End Hp8kL 20261119 Claude Code
        try {
          const query = new URLSearchParams();
          if (sessionId !== '') query.set('sessionId', sessionId);
          // @AI-Begin Gd5wQ 20261119 Claude Code
          // 多取一些任务，才能发现非最新任务上的待授权请求
          query.set('limit', '8');
          // @AI-End Gd5wQ 20261119 Claude Code
          query.set('after', '0');
          const body = await requestJson(ROUTES + '/state?' + query.toString(), { allowFailure: true });
          const jobs = Array.isArray(body.jobs) ? body.jobs.filter(isJob) : [];
          activeJob = jobs.find((job) => isActiveStatus(job.status) === true) ?? null;
          // @AI-Begin Bc4pS 20261118 Claude Code
          if (activeJob !== null) {
            lastActiveId = activeJob.id;
            lastActiveAt = Date.now();
          }
          // @AI-End Bc4pS 20261118 Claude Code
          // @AI-Begin Qm3vN 20261119 Claude Code
          pendingEntry = findPendingPermission(jobs);
          // @AI-End Qm3vN 20261119 Claude Code
        } catch (caught) {
          warn(caught);
        }
        if (stopped === true) return;
        // @AI-Begin Bw6yF 20261119 Claude Code
        // 有任务在等授权：面板已打开时只登记，未打开则立即拉起面板
        if (pendingEntry !== null) {
          const permKey = 'perm:' + pendingEntry.job.id + ':' + pendingEntry.pending.requestId;
          if (handled.has(permKey) !== true) {
            handled.add(permKey);
            if (hasTab() !== true) {
              try {
                ctx.sidebarRight.openTabIn(sessionId, SIDEBAR_KIND, {});
              } catch (caught) {
                warn(caught);
              }
              scheduleRetry(0);
            }
          }
        }
        // @AI-End Bw6yF 20261119 Claude Code
        if (hasTab() === true) {
          if (activeJob !== null) handled.add(activeJob.id);
          // 面板已选中的任务也算「已处理」，避免用户切走后反复弹面板
          const pinned = selectedJobBySession.get(sessionId);
          if (typeof pinned === 'string' && pinned !== '') handled.add(pinned);
        } else if (activeJob !== null && handled.has(activeJob.id) !== true) {
          handled.add(activeJob.id);
          try {
            ctx.sidebarRight.openTabIn(sessionId, SIDEBAR_KIND, {});
          } catch (caught) {
            warn(caught);
          }
          scheduleRetry(0);
        }
        // @AI-Begin Hq7wZ 20261119 Claude Code
        const recent = pendingEntry !== null || Date.now() - lastActiveAt <= AUTO_OPEN_ACTIVE_WINDOW_MS;
        // @AI-End Hq7wZ 20261119 Claude Code
        schedule(recent === true ? AUTO_OPEN_FAST_MS : AUTO_OPEN_SLOW_MS);
      }

      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
      if (typeof document !== 'undefined' && document.hidden === true) {
        // 隐藏时暂停轮询，等可见后由 visibilitychange 唤醒
      } else {
        void tick();
      }

      return () => {
        stopped = true;
        if (timer !== null) clearTimeout(timer);
        if (retryTimer !== null) clearTimeout(retryTimer);
        timer = null;
        retryTimer = null;
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }

    /**
     * 无 UI 的自动打开挂载点：挂载即启动，卸载即清理。
     * @param props - `start`。
     * @returns null。
     */
    function AutoOpen({ start }) {
      useEffect(() => {
        if (typeof start !== 'function') return undefined;
        return start();
      }, [start]);
      return null;
    }
    // @AI-End Ju2qX 20261118 Claude Code

    // @AI-Begin Zs4Le 20261203 Claude Code
    /**
     * 把 `/config` 返回的配置整理成表单草稿（补齐类型与缺省值）。
     * @param config - Host 下发的配置对象。
     * @returns 字段值齐全的草稿。
     */
    function draftFromConfig(config) {
      const source = config !== null && typeof config === 'object' ? config : {};
      const draft = {};
      for (const field of SETTINGS_FIELDS) {
        const fallback = CONFIG_FALLBACK[field.key];
        const value = Object.prototype.hasOwnProperty.call(source, field.key) ? source[field.key] : fallback;
        if (field.kind === 'list') {
          draft[field.key] = Array.isArray(value) ? value.map((item) => String(item)) : [];
        } else if (field.kind === 'number') {
          const number = Number(value);
          draft[field.key] = Number.isFinite(number) ? number : 0;
        } else if (field.kind === 'switch') {
          draft[field.key] = value === true;
        } else {
          draft[field.key] = typeof value === 'string' ? value : String(fallback ?? '');
        }
      }
      return draft;
    }
    // @AI-End Zs4Le 20261203 Claude Code

    // @AI-Begin Af6Mf 20261203 Claude Code
    /**
     * 把工具清单文本按行拆成数组（trim、丢空行）。
     * @param text - 文本域内容。
     * @returns 工具名数组。
     */
    function listFromText(text) {
      return String(text ?? '')
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter((item) => item !== '');
    }
    // @AI-End Af6Mf 20261203 Claude Code

    // @AI-Begin Bg8Ng 20261203 Claude Code
    /**
     * 渲染一个设置字段：标签 + 一行说明 + 控件（text / select / textarea / list / number / switch）。
     * @param field - {@link SETTINGS_GROUPS} 中的字段描述。
     * @param draft - 当前表单值。
     * @param onChange - 字段变更回调。
     * @param disabled - 是否禁用控件（保存中）。
     * @returns 字段行元素。
     */
    function renderSettingsField(field, draft, onChange, disabled) {
      const value = draft[field.key];
      const controlId = 'dsh-claude-cli-cfg-' + field.key;
      const labelText = t(field.labelKey);
      let control;

      if (field.kind === 'switch') {
        const checked = value === true;
        control = h('button', {
          id: controlId,
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': labelText,
          className: 'cc-cfgSwitch' + (checked ? ' cc-cfgSwitch--on' : ''),
          disabled,
          onClick: () => onChange(field.key, checked !== true),
        });
      } else if (field.kind === 'select') {
        control = h('select', {
          id: controlId,
          className: 'cc-cfgSelect',
          'aria-label': labelText,
          value: typeof value === 'string' ? value : '',
          disabled,
          onChange: (event) => onChange(field.key, event.target.value),
        }, (field.options ?? []).map((option) => h('option', {
          key: option.value === '' ? '__default' : option.value,
          value: option.value,
        }, t(option.labelKey))));
      } else if (field.kind === 'list') {
        control = h('textarea', {
          id: controlId,
          className: 'cc-cfgTextarea',
          'aria-label': labelText,
          value: Array.isArray(value) ? value.join('\n') : '',
          disabled,
          onChange: (event) => onChange(field.key, listFromText(event.target.value)),
        });
      } else if (field.kind === 'textarea') {
        control = h('textarea', {
          id: controlId,
          className: 'cc-cfgTextarea',
          'aria-label': labelText,
          value: typeof value === 'string' ? value : '',
          disabled,
          onChange: (event) => onChange(field.key, event.target.value),
        });
      } else if (field.kind === 'number') {
        control = h('input', {
          id: controlId,
          className: 'cc-cfgInput',
          type: 'number',
          min: field.min,
          max: field.max,
          step: field.step,
          'aria-label': labelText,
          value: typeof value === 'number' && Number.isFinite(value) ? String(value) : '0',
          disabled,
          onChange: (event) => onChange(field.key, event.target.value === '' ? 0 : Number(event.target.value)),
        });
      } else {
        control = h('input', {
          id: controlId,
          className: 'cc-cfgInput',
          type: 'text',
          'aria-label': labelText,
          value: typeof value === 'string' ? value : '',
          placeholder: field.placeholderKey === undefined ? undefined : t(field.placeholderKey),
          disabled,
          onChange: (event) => onChange(field.key, event.target.value),
        });
      }

      const unlimited = field.zeroUnlimited === true && value === 0
        ? h('span', { className: 'cc-cfgUnit' }, t('settings.option.unlimited'))
        : null;

      return h('div', { className: 'cc-cfgRow', key: field.key },
        h('div', { className: 'cc-cfgRowHead' },
          h('label', { className: 'cc-cfgLabel', htmlFor: controlId }, labelText),
          h('p', { className: 'cc-cfgFieldHint' }, t(field.hintKey)),
        ),
        h('div', { className: 'cc-cfgControl' }, control, unlimited),
      );
    }
    // @AI-End Bg8Ng 20261203 Claude Code

    /** 本插件在版本中心里的名称。 */
    const VERSION_PLUGIN_NAME = 'dsh-claude-cli';
    /** 版本中心（dsh-plugin-groups）提供的同源路由前缀。 */
    const VERSION_API_BASE = '/api/dsh-plugin-groups/versions';

    /**
     * 判断是否为非数组对象。
     * @param value - 任意值。
     * @returns 是否为对象记录。
     */
    function isRecord(value) {
      return value !== null && typeof value === 'object' && Array.isArray(value) !== true;
    }

    /**
     * 取对象上的数组字段，非数组时回退为空数组。
     * @param value - 任意值。
     * @param key - 字段名。
     * @returns 数组。
     */
    function arrayOf(value, key) {
      if (!isRecord(value)) return [];
      return Array.isArray(value[key]) ? value[key] : [];
    }

    /**
     * 取可用的 fetch 实现：浏览器优先 window.fetch，其余环境回退到全局 fetch。
     * @returns fetch 函数或 null。
     */
    function versionFetcher() {
      if (typeof window !== 'undefined' && window !== null && typeof window.fetch === 'function') {
        return window.fetch.bind(window);
      }
      if (typeof fetch === 'function') return fetch.bind(globalThis);
      return null;
    }

    /**
     * 请求版本中心 JSON 路由。
     * @param suffix - `/list` 或 `/upgrade`。
     * @param options - `{ method, body }`。
     * @returns 解析后的响应体；HTTP 非 2xx 时抛出异常。
     */
    async function requestVersionJson(suffix, options) {
      const fetcher = versionFetcher();
      if (fetcher === null) throw new Error('fetch unavailable');
      const opts = isRecord(options) ? options : {};
      const method = typeof opts.method === 'string' ? opts.method : 'GET';
      const init = { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
      if (opts.body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
      const response = await fetcher(`${VERSION_API_BASE}${suffix}`, init);
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!isRecord(response) || response.ok !== true) {
        const status = isRecord(response) && typeof response.status === 'number' ? response.status : 0;
        const detail = isRecord(payload) && typeof payload.message === 'string' && payload.message !== ''
          ? payload.message
          : `HTTP ${status}`;
        const failure = new Error(detail);
        failure.status = status;
        throw failure;
      }
      return payload;
    }

    /** 版本升级运行态：放在组件外，面板关闭重开时升级中状态与结果不丢失。 */
    const versionUpgradeState = { phase: 'idle', message: '', version: '' };
    /** 订阅升级运行态变化的回调集合（同一时刻最多挂载一个版本卡片）。 */
    const versionUpgradeListeners = new Set();

    /**
     * 更新升级运行态并通知已挂载的版本卡片。
     * @param phase - 运行态阶段。
     * @param message - 结果说明。
     * @param version - 升级后的版本号。
     */
    function publishVersionUpgrade(phase, message, version) {
      versionUpgradeState.phase = phase;
      versionUpgradeState.message = message;
      versionUpgradeState.version = version;
      versionUpgradeListeners.forEach((listener) => {
        try {
          listener(phase, message, version);
        } catch {
          // 单个监听器异常不应打断升级流程。
        }
      });
    }

    /**
     * 设置页底部的插件版本卡片：展示本插件版本，有新版本时可一键升级。
     * 检测与升级由 dsh-plugin-groups 的版本中心路由完成，路由不可用时降级提示。
     * @returns 版本区元素。
     */
    function VersionCard() {
      const [state, setState] = useState({ phase: 'loading', item: null });
      const [reload, setReload] = useState(0);
      const [upgrade, setUpgrade] = useState(() => ({
        phase: versionUpgradeState.phase,
        message: versionUpgradeState.message,
      }));

      useEffect(() => {
        const listener = (phase, message, version) => {
          setUpgrade({ phase, message });
          if (phase !== 'done') return;
          // 成功升级后先把旧条目改为已是最新，刷新期间按钮既不可见也不会被重复点击。
          setState((previous) => {
            if (!isRecord(previous.item)) return previous;
            const nextItem = Object.assign({}, previous.item, { hasUpdate: false });
            if (version !== '') nextItem.local = version;
            return { phase: 'refreshing', item: nextItem };
          });
          setReload((value) => value + 1);
        };
        versionUpgradeListeners.add(listener);
        return () => {
          versionUpgradeListeners.delete(listener);
        };
      }, []);

      useEffect(() => {
        let alive = true;
        setState((previous) => ({
          phase: previous.item === null ? 'loading' : 'refreshing',
          item: previous.item,
        }));
        // 刷新失败保留上一份可用结果；只有首次探测失败才降级为未启用。
        const fallback = (previous) => (isRecord(previous.item)
          ? { phase: 'ready', item: previous.item }
          : { phase: 'missing', item: null });
        requestVersionJson('/list', { method: 'GET' })
          .then((data) => {
            if (!alive) return;
            if (!isRecord(data) || data.ok !== true) {
              setState(fallback);
              return;
            }
            const plugins = arrayOf(data, 'plugins');
            const found = plugins.find((plugin) => isRecord(plugin) && plugin.name === VERSION_PLUGIN_NAME);
            setState({ phase: 'ready', item: found === undefined ? null : found });
          })
          .catch(() => {
            // 路由不存在（404）或请求异常时首次降级为「版本中心未启用」。
            if (!alive) return;
            setState(fallback);
          });
        return () => {
          alive = false;
        };
      }, [reload]);

      /** 二次确认后调用版本中心升级本插件；完成后由监听器刷新版本列表。 */
      const doUpgrade = () => {
        if (versionUpgradeState.phase === 'upgrading' || state.phase === 'refreshing') return;
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && window.confirm(t('version.confirm')) !== true) {
          return;
        }
        publishVersionUpgrade('upgrading', '', '');
        requestVersionJson('/upgrade', { method: 'POST', body: { name: VERSION_PLUGIN_NAME } })
          .then((data) => {
            const ok = isRecord(data) && data.ok === true;
            const message = isRecord(data) && typeof data.message === 'string' ? data.message : '';
            const version = isRecord(data) && typeof data.version === 'string' ? data.version : '';
            publishVersionUpgrade(ok ? 'done' : 'failed', message, ok ? version : '');
          })
          .catch((error) => {
            publishVersionUpgrade('failed', messageOf(error), '');
          });
      };

      const upgrading = upgrade.phase === 'upgrading';
      const refreshing = state.phase === 'refreshing';
      const resultTone = upgrade.phase === 'failed' ? 'error' : 'ok';
      const resultText = upgrade.phase === 'done'
        ? t('version.done') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
        : (upgrade.phase === 'failed'
          ? t('version.failed') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
          : '');

      if (state.phase === 'missing') {
        return h('div', { className: 'cc-version' },
          h('span', { className: 'cc-versionTitle' }, t('version.title')),
          h('span', { className: 'cc-versionState' }, t('version.centerMissing')),
          resultText !== ''
            ? h('span', { className: 'cc-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
            : null);
      }
      if (state.phase === 'loading') {
        return h('div', { className: 'cc-version' },
          h('span', { className: 'cc-versionTitle' }, t('version.title')),
          h('span', { className: 'cc-versionState' }, t('label.loading')));
      }

      const item = isRecord(state.item) ? state.item : null;
      const local = item !== null && typeof item.local === 'string' && item.local !== '' ? item.local : '—';
      const latest = item !== null && typeof item.latest === 'string' && item.latest !== '' ? item.latest : '—';
      const hasUpdate = item !== null && item.hasUpdate === true;
      const itemMessage = item !== null && typeof item.message === 'string' ? item.message : '';
      const failedCheck = item !== null && item.state === 'error';
      const checkDetail = failedCheck && itemMessage !== '' ? itemMessage : '';
      const noRelease = item === null || item.state === 'no-release' || latest === '—';
      const statusKind = failedCheck ? 'error' : (hasUpdate ? 'update' : (noRelease ? 'none' : 'ok'));
      const statusText = failedCheck
        ? t('version.checkFailed')
        : (hasUpdate ? t('version.hasUpdate') : (noRelease ? t('version.noRelease') : t('version.upToDate')));

      return h('div', { className: 'cc-version' },
        h('span', { className: 'cc-versionTitle' }, t('version.title')),
        h('span', { className: 'cc-versionKv' },
          t('version.local'), ' ', h('span', { className: 'cc-versionValue' }, local)),
        h('span', { className: 'cc-versionKv' },
          t('version.latest'), ' ', h('span', { className: 'cc-versionValue' }, latest)),
        h('span', { className: 'cc-versionState', 'data-state': statusKind }, statusText),
        checkDetail !== ''
          ? h('span', { className: 'cc-versionMsg', 'data-tone': 'error', role: 'alert' }, checkDetail)
          : null,
        resultText !== ''
          ? h('span', { className: 'cc-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
          : null,
        h('span', { className: 'cc-versionSpacer' }),
        hasUpdate
          ? h('button', {
            type: 'button',
            className: 'cc-cfgBtn cc-cfgBtn--primary',
            disabled: upgrading || refreshing,
            'aria-busy': upgrading ? 'true' : undefined,
            onClick: doUpgrade,
          }, upgrading ? t('version.upgrading') : t('version.upgrade'))
          : null);
    }

    // @AI-Begin Ch3Ph 20261203 Claude Code
    /**
     * 插件设置页：读取 `/config` 渲染分组表单，保存回当前 profile。
     *
     * `canSave=false` 时禁用保存并提示手工编辑 `cordis.patch.yml`；加载失败提供重试，
     * 保存失败在状态栏显示中文原因，成功后在底部提示插件会重新加载生效。
     * @returns 设置页元素。
     */
    function ClaudeCliSettingsPage() {
      const [draft, setDraft] = useState(null);
      const [defaults, setDefaults] = useState(null);
      const [canSave, setCanSave] = useState(false);
      const [status, setStatus] = useState({ kind: 'loading' });
      const [saving, setSaving] = useState(false);

      const load = useCallback(async () => {
        setStatus({ kind: 'loading' });
        try {
          const body = await requestJson(ROUTES + '/config', { allowFailure: true });
          setDraft(draftFromConfig(body?.config));
          setDefaults(draftFromConfig(body?.defaults ?? CONFIG_FALLBACK));
          setCanSave(body?.canSave === true);
          setStatus({ kind: 'ready' });
        } catch (error) {
          setStatus({ kind: 'loadFailed', error: messageOf(error) });
        }
      }, []);

      useEffect(() => {
        load();
      }, [load]);

      const setField = useCallback((key, value) => {
        setDraft((prev) => (prev === null ? prev : { ...prev, [key]: value }));
      }, []);

      const reset = useCallback(() => {
        setDraft(defaults === null ? null : draftFromConfig(defaults));
        setStatus({ kind: 'ready' });
      }, [defaults]);

      const save = useCallback(async () => {
        if (saving || canSave !== true || draft === null) return;
        setSaving(true);
        setStatus({ kind: 'saving' });
        try {
          const body = await requestJson(ROUTES + '/config', {
            method: 'POST',
            body: { config: draft },
          });
          setDraft(draftFromConfig(body?.config));
          setStatus({ kind: 'saved' });
        } catch (error) {
          setStatus({ kind: 'saveFailed', error: messageOf(error) });
        } finally {
          setSaving(false);
        }
      }, [canSave, draft, saving]);

      let statusText = '';
      if (status.kind === 'loading') statusText = t('settings.state.loading');
      else if (status.kind === 'saving') statusText = t('settings.state.saving');
      else if (status.kind === 'saved') statusText = t('settings.state.saved');
      else if (status.kind === 'saveFailed') statusText = t('settings.state.failed', { error: status.error });
      else if (status.kind === 'loadFailed') statusText = t('settings.state.loadFailed', { error: status.error });

      const showGroups = draft !== null && status.kind !== 'loadFailed';

      return h('section', { className: 'cc-cfg' },
        h('header', { className: 'cc-cfgHead' },
          h('h2', { className: 'cc-cfgTitle' }, t('settings.title')),
          h('p', { className: 'cc-cfgIntro' }, t('settings.intro')),
        ),
        status.kind === 'loadFailed'
          ? h('div', { className: 'cc-cfgNotice cc-cfgNotice--error' },
            h('span', null, statusText),
            h('button', { type: 'button', className: 'cc-cfgRetry', onClick: load }, t('settings.action.reload')),
          )
          : null,
        canSave !== true && status.kind !== 'loading' && status.kind !== 'loadFailed'
          ? h('p', { className: 'cc-cfgNotice' }, t('settings.state.noSave'))
          : null,
        showGroups
          ? SETTINGS_GROUPS.map((group) => h('div', { className: 'cc-cfgGroup', key: group.key },
            h('h3', { className: 'cc-cfgGroupTitle' }, t(group.titleKey)),
            h('p', { className: 'cc-cfgGroupHint' }, t(group.hintKey)),
            h('div', { className: 'cc-cfgRows' },
              group.fields.map((field) => renderSettingsField(field, draft, setField, saving)),
            ),
          ))
          : null,
        h('div', { className: 'cc-cfgActions' },
          h('button', {
            type: 'button',
            className: 'cc-cfgBtn cc-cfgBtn--primary',
            disabled: saving || canSave !== true || draft === null,
            onClick: save,
          }, t('settings.action.save')),
          h('button', {
            type: 'button',
            className: 'cc-cfgBtn',
            disabled: saving || draft === null,
            onClick: reset,
          }, t('settings.action.reset')),
          h('span', { className: 'cc-cfgStatus' }, statusText),
        ),
        status.kind === 'saved'
          ? h('p', { className: 'cc-cfgNote' }, t('settings.state.reloadHint'))
          : null,
        h('div', { className: 'cc-cfgGroup' },
          h(VersionCard)),
      );
    }
    // @AI-End Ch3Ph 20261203 Claude Code

    // @AI-Begin Sc7gE 20261113 DSH
    /**
     * 挂载插件面：中英字典对、极简主义样式表、`conversation.view` 视图。
     * @param ctx - Client 根上下文。
     */
    function apply(ctx) {
      // @AI-Begin Pb2rF 20261118 Claude Code
      // 记录宿主上下文，整页视图据此判断并触发「在右侧栏打开」
      hostCtx = ctx;
      // @AI-End Pb2rF 20261118 Claude Code
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'claude-cli: dictionaries');
      boundTranslate = ctx.locale.bind(NS);
      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined;
        const existing = document.getElementById(STYLE_ID);
        const style = existing !== null ? existing : document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS_TEXT;
        if (existing === null) document.head.appendChild(style);
        return () => {
          style.remove();
        };
      }, 'claude-cli: styles');
      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: VIEW_ID,
        order: VIEW_ORDER,
        locale: NS,
        label: () => t('view.label'),
      }, ClaudeCliView));
      // @AI-Begin Hm6Um 20261203 Claude Code
      // 设置页：与事件流视图共用文案命名空间，保存走 Host 的 /config 路由。
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'claude-cli',
        order: 20,
        label: () => t('settings.nav'),
        locale: NS,
      }, ClaudeCliSettingsPage));
      // @AI-End Hm6Um 20261203 Claude Code
      // @AI-Begin Pm8vK 20261118 Claude Code
      // @AI-Begin Hq5nM 20261118 Claude Code
      // 旧版 DSH 可能没有右侧栏服务：缺失时静默降级，只保留整页视图
      const canUseSidebarTabs = ctx.sidebarRightTabs !== undefined && ctx.sidebarRightTabs !== null
        && typeof ctx.sidebarRightTabs.register === 'function';
      const canUseSidebarRight = ctx.sidebarRight !== undefined && ctx.sidebarRight !== null
        && typeof ctx.sidebarRight.openTabIn === 'function'
        && typeof ctx.sidebarRight.tabsIn === 'function';
      if (canUseSidebarTabs !== true) {
        try {
          console.warn('[dsh-claude-cli] 宿主未提供 sidebarRightTabs，仅注册整页视图');
        } catch {
          /* 宿主可能禁用了 console */
        }
      }
      if (canUseSidebarTabs === true) {
      // @AI-End Hq5nM 20261118 Claude Code
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: 'dsh-claude-cli',
        kind: SIDEBAR_KIND,
        priority: 'extension',
        title: () => t('view.label'),
      }), 'claude-cli: sidebar tab type');
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: 'dsh-claude-cli',
        locale: NS,
      }, SidebarBody)), 'claude-cli: sidebar body');
      // @AI-Begin Jw8pR 20261118 Claude Code
      }
      if (canUseSidebarTabs === true && canUseSidebarRight === true) {
      // @AI-End Jw8pR 20261118 Claude Code
      ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'claude-cli-auto-open',
        locale: NS,
        inject: (sessionId) => autoOpenPropsFor(ctx, sessionId),
      }, AutoOpen)), 'claude-cli: auto open');
      // @AI-Begin Kd4sX 20261118 Claude Code
      }
      // @AI-End Kd4sX 20261118 Claude Code
      // @AI-End Pm8vK 20261118 Claude Code
    }

    // @AI-Begin Gd6wS 20261118 Claude Code
    return { inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'], apply };
    // @AI-End Gd6wS 20261118 Claude Code
    // @AI-End Sc7gE 20261113 DSH
  },
});
