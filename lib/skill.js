// @AI-Begin Sk9tR 20261113 DSH
/**
 * 插件自带技能：`claude-cli-delegation`。
 *
 * 技能是给模型看的操作手册——把它派出去比在工具描述里堆文字更省上下文，
 * 也保证卸载旧委派插件后「怎么正确地派活」这条知识仍然在。
 *
 * @see https://docs.deepseek.com/dsh/skills
 */

/**
 * 技能内容（Markdown 行数组，DSH 会原样拼进技能正文）。
 */
const CONTENT = [
  '# Claude Code 委派规程（claude_cli）',
  '',
  '> **外包的是「读遍仓库再实现」，不是「定义什么叫做对」。**',
  '',
  '- 读代码 / 定位 / 实现 / 自测 → Claude Code 的活（实现代码让它写全）',
  '- 业务规则 / 验收标准 / 接口签名 → 主代理或用户的活，**派之前先定完**',
  '',
  '## 一、开派前置检查（三条全过才派）',
  '',
  '1. **验收标准能不能写成具体断言？** 写不出 → 需求还没成形，先补测试或决策表。',
  '2. **要不要向它解释「为什么」？** 要 → 改用决策表 / 测试用例表达。任务书里不写业务背景，领域背景最多一句话。',
  '3. **边界能不能用路径说清？** 只改哪些目录、禁止改哪些文件。说不清 → 任务太大，先拆。',
  '',
  '## 二、任务书模板',
  '',
  '```markdown',
  '目标：<一句话，可验收>',
  '',
  '背景（最多一句）：<仅当不写就无法理解>',
  '',
  '边界：',
  '- 只改：<路径/目录>',
  '- 禁止改：<路径>',
  '- 完成标准（命令 + 期望输出）：<`npm test` 全绿 / `curl` 返回 200 与字段 X>',
  '',
  '验收断言：',
  '1. <具体断言>',
  '2. <具体断言>',
  '',
  '交付：改动文件清单 + 每条断言的证据（命令输出摘要）。',
  '```',
  '',
  '任务书直接作为 `task` 参数传入，越具体越好；`cwd` 传**绝对路径**的项目根。',
  '',
  '## 三、工具参数（`claude_cli`）',
  '',
  '| 参数 | 用法 |',
  '| --- | --- |',
  '| `task` | 任务书全文（必填） |',
  '| `cwd` | 项目根绝对路径；缺省为当前会话 cwd |',
  '| `model` / `effort` | 覆盖默认模型 / 思考强度（low…max） |',
  // @AI-Begin Ab3dE 20261116 Claude Code
  '| `permissionMode` | 默认 `bypassPermissions`（全放行，适合委派）；需要只读/审慎时传 `acceptEdits` 或 `plan`；注意 `acceptEdits` 下 cwd 之外的工具调用会被自动拒绝（`permissionPrompts: none` 没有审批面） |',
  // @AI-End Ab3dE 20261116 Claude Code
  '| `allowedTools` | 追加放行的工具名（逗号列表由插件拼） |',
  '| `resume` | 续接会话：Claude session uuid，或 `latest` 续最近一次 |',
  '| `maxBudgetUsd` | 本次花费上限，防止跑飞 |',
  '| `run_in_background` | 长任务（>2 分钟）用 true，随后 `job_output` 取回 |',
  // @AI-Begin Dj6Fw 20261203 Claude Code
  '| `timeoutMs` | 覆盖默认硬超时毫秒数；`0` = 不限制（默认不限制，只有显式设置才会超时） |',
  // @AI-End Dj6Fw 20261203 Claude Code
  '',
  '## 四、前台 / 后台',
  '',
  '- **前台**：`run_in_background` 省略。工具一直等到任务结束，返回固定页脚（session / job / model / turns / cost / tools / cwd / status）+ 最终正文。',
  '- **后台**：`run_in_background: true` 立刻拿到 `job_xxx`；之后用 `job_output` 轮询，`job_kill` 取消。',
  '- 两者都能在会话页「Claude Code」视图看到实时事件流（思考 / 工具调用 / 命令输出 / 结果）。',
  '',
  '## 五、回传验收',
  '',
  '1. 先看页脚：`status` 必须是 `completed`，否则按失败处理，不要描述成「已完成」。',
  '2. 再读正文：只信它给出的**证据**（命令输出、改动文件清单），不信它的总结口号。',
  '3. 需要复核的改动，自己在主任务里跑一遍关键断言（测试 / 类型检查 / 启动一次）。',
  '4. `tools:` 行能看它到底动了什么：只有 Read/Grep 说明它没落地，要找它要说明。',
  '',
  '## 六、常见失败与处理',
  '',
  '| 现象 | 原因 | 处理 |',
  '| --- | --- | --- |',
  '| `permission` 事件显示 denied | 权限模式或 allowedTools 不足 | 提高 `permissionMode`，或把工具名加进 `allowedTools` |',
  // @AI-Begin Ek3Gx 20261203 Claude Code
  '| 长时间无 `result` | 任务过大或卡在等待输入 | 缩小任务、用 `job_output` 看进展，或 `job_kill` 后重派 |',
  '| `status: timeout` | 显式设置了 `timeoutMs > 0` 且运行超过该时长（默认不限制） | 返回文本里已带「已产生的输出」；需要继续就 `resume` 续接或拆小任务 |',
  // @AI-End Ek3Gx 20261203 Claude Code
  '| `status: failed` + 认证报错 | CLI 未登录 / 凭据过期 | 先在本机终端跑一次 `claude -p "hi"` 排查 |',
  '| 工具调用 EPERM（Bash 等） | 宿主沙箱禁止孙进程 | 让 Claude 用 Read/Write/Edit 完成，别依赖 shell |',
  '',
  '## 七、反模式',
  '',
  '- ❌ 任务书写「优化一下性能」「看看有没有问题」——没有断言就没有验收。',
  '- ❌ 把需求讨论整段贴进去让它「自己判断」——它会自己发明规则。',
  '- ❌ 前台模式派 10 分钟的任务——主任务会被拖住；改后台。',
  '- ❌ 只看它的总结就回报用户——先看页脚与证据。',
  // @AI-Begin Sk7Pw 20261116 Claude Code
  '',
  '## 八、权限中继（可选）',
  '',
  '- 默认全放行（`bypassPermissions`），不需要任何额外操作。',
  '- 需要管控时，在 `claude_cli` 入参里传 `permissionRelay: true`（或让插件配置 `permissionRelay: true`）；同时把 `permissionMode` 调到 `acceptEdits` 等会更安全（默认的 `bypassPermissions` 不会产生审批请求）。',
  '- 任务暂停时，返回页脚会出现 `pending: <工具名>（用 claude_cli_permission 审批后继续）`；先向用户确认，再调用 `claude_cli_permission`（`jobId` 必填，`requestId` 省略即取最早一条，`decision` 为 `allow` 或 `deny`）。',
  '- 拒绝时必须在 `message` 里写清原因，Claude 会带着这条原因继续执行。',
  '- 需要审批时建议配合 `run_in_background: true`，否则前台调用会一直等到审批完成，主任务没有机会调用审批工具。',
  // @AI-End Sk7Pw 20261116 Claude Code
];

// @AI-Begin Tq4Zm 20261217 Claude Code
/**
 * 技能定义对象。
 * @type {{ name: string, description: string, whenToUse: string, source: string, content: string }}
 */
// @AI-End Tq4Zm 20261217 Claude Code
export const DELEGATION_SKILL = {
  name: 'claude-cli-delegation',
  description: '委派 Claude Code CLI（本插件工具 claude_cli）的完整规程：任务书模板 + 开派前置检查 + '
    + '前台/后台用法 + 回传验收 + 常见失败处理。要派编码子任务给本机 Claude Code，或用户说'
    + '「派 Claude 写/改代码」「让 Claude Code 做」时用它。',
  whenToUse: '用户要求写/改代码且任务自包含、边界清晰时；或需要查看/续接 Claude Code 会话时。',
  source: 'runtime',
  // @AI-Begin Vr8Np 20261217 Claude Code
  content: CONTENT.join('\n'),
  // @AI-End Vr8Np 20261217 Claude Code
};
// @AI-End Sk9tR 20261113 DSH

// @AI-Begin Pd4vK 20261113 DSH
/**
 * 插件自带技能：`parallel-dev`（并行开发编排）。
 *
 * 从已下线的 `dsh-claude-delegate` 插件移植（原名同），保持 SOP 与决策树不变，
 * 只把工具名与参数口径对齐本插件的 `claude_cli`（见 CONTRACT.md §2），
 * 以免卸载旧插件后「并行开发 A 和 B」这条能力消失。
 *
 * @see https://docs.deepseek.com/dsh/skills
 */

/**
 * 技能内容（Markdown 行数组，DSH 会原样拼进技能正文）。
 */
const PARALLEL_CONTENT = [
  '# 并行开发编排 SOP（parallel-dev）',
  '',
  'DSH 是编排者：把"并行开发多个模块"这件事自动落地，用户只提需求、不问技术细节（包括是否用 worktree）。',
  '',
  '## 何时用 / 何时不用',
  '- 用：用户要求并行/同时开发多个模块或任务；多个任务互不依赖或依赖关系已明确；大任务可拆成多个自包含子任务。',
  '- 不用：单一任务、串行即可满足（默认）；任务之间强依赖且无法并行（先做 A 才能做 B）；用户没有表达并行意图。',
  '',
  '## 决策树（先想清楚，再动手）',
  '1. 并行任务数 ≥ 2 且都涉及写代码？否 → 串行顺序做，不建 worktree，不打扰用户。',
  '2. 任务改的是同一个仓库？否 → 各自独立目录，直接并行，不建 worktree。',
  '3. 改动文件可能重叠？已确认完全不重叠 → 可共享工作区并行；否则/不确定 → 用 worktree 隔离。',
  '4. 用 worktree：每个任务一个分支（feat/<模块名>）+ 一个独立目录（../proj-<模块名>），互不踩文件。',
  '',
  '## 确认边界（只问业务，绝不问技术）',
  '- 明确说"并行/一起/同时/分开做" → 直接执行，不确认。',
  '- 没提并行 → 默认串行，不确认，按合理顺序逐个做。',
  '- 暗示了并行但没说清（如"这两个都很急""两个都做完"）→ 确认一次，只问业务："A 和 B 要并行推进，还是先后做？"',
  '- 永远不要问用户"要不要开 worktree / 用哪个分支"——那是编排层的职责。',
  '',
  '## worktree 操作（命令模板，用户不可见，直接执行）',
  '- 查看现有：git worktree list',
  '- 建 worktree：git worktree add ../proj-<模块名> feat/<模块名>（从 main 拉出）',
  '- 注意：同一分支不能 checkout 到两个 worktree；main 只保留一个集成用 worktree。',
  '',
  '## 并行分派',
  '- 每个任务用 claude_cli 委派，cwd 指向对应 worktree 的绝对路径，建议 run_in_background: true 并行跑。',
  '- 任务书照 claude-cli-delegation 技能的任务书模板：目标 / 相关文件绝对路径 / 约束（构建验证命令、禁止事项）/ 验收。',
  '- 依赖模块之间：先定接口契约（把接口定义写进各自任务书），或让下游任务引用上游分支的提交。',
  '- 派完不要空等：用 job_output（job_id）增量读进展，或直接在会话页「Claude Code」视图看实时事件流；各自 review 产出，不满意带反馈再派一轮（resume 传该任务的 claude session id，或传 latest 续最近一次）。',
  '',
  '## 集成与收尾',
  '- 每个模块完成：在其 worktree 里跑构建/测试验证通过后提交（git -C ../proj-<名> commit）。',
  '- 全部完成后：回主 worktree（main），逐个 merge 各分支，跑一次整体构建/测试。',
  '- 清理：git worktree remove ../proj-<模块名>（保留分支或删除均可）。',
  '- 集成冲突：按模块边界解决；小步提交（每模块一个可编译增量）能显著减少冲突。',
  '',
  '## 注意',
  '- 每个 worktree 独立装依赖/构建（node_modules 各自一份，磁盘占用翻倍是并行的正常代价）。',
  '- 不要跨 worktree 同时 push 同一个分支；push 统一走 main 集成后的提交。',
  '- 用户关心的是结果：并行方案、分支名、worktree 目录都不需要汇报细节，只汇报"哪些模块已完成/进行中/阻塞"。',
  // @AI-Begin Sk8Qx 20261116 Claude Code
  '',
  '## 权限中继（可选）',
  '- 默认全放行，不需要额外操作。',
  '- 需要管控某个并行任务时，在该任务的 `claude_cli` 入参传 `permissionRelay: true`；任务暂停后会显示 `pending: <工具名>`。',
  '- 暂停后先向用户确认，再调用 `claude_cli_permission`（`jobId` 必填；`requestId` 省略取最早一条；`decision` 为 `allow` 或 `deny`）；拒绝必须带 `message` 说明原因。',
  '- 并行任务建议配合 `run_in_background: true`，便于主任务在等待审批期间继续处理其他任务。',
  // @AI-End Sk8Qx 20261116 Claude Code
];

// @AI-Begin Wx2Ky 20261217 Claude Code
/**
 * 技能定义对象（`parallel-dev`）。
 * @type {{ name: string, description: string, whenToUse: string, source: string, content: string }}
 */
// @AI-End Wx2Ky 20261217 Claude Code
export const PARALLEL_DEV_SKILL = {
  name: 'parallel-dev',
  description: '并行开发编排：把多个开发任务自动编排成并行执行——判断是否需要用 git worktree、自动建分支与目录、'
    + '并行分派给 claude_cli、完成后集成。用户只需要说"并行开发 A 和 B"，不需要懂任何 git 细节。',
  whenToUse: '用户要求并行/同时开发多个模块或任务（"一起做""并行""同时推进""分开做"）；或用户列出多个开发目标且明显希望加快整体进度；或单个大任务需要拆分并行。',
  source: 'runtime',
  // @AI-Begin Yc5Jd 20261217 Claude Code
  content: PARALLEL_CONTENT.join('\n'),
  // @AI-End Yc5Jd 20261217 Claude Code
};
// @AI-End Pd4vK 20261113 DSH
