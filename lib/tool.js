// @AI-Begin T1aB5 20261113 DSH
/**
 * `claude_cli` 工具定义（CONTRACT §2）与返回文本组装。
 *
 * 工具只做三件事：把入参与配置默认值合并 → 交给 jobs 起任务 → 按契约固定结构组装返回文本。
 * 任何失败都收敛为一段可读的返回文本（`Claude Code 执行失败：…`），不向模型抛异常。
 *
 * @module dsh-claude-cli/lib/tool
 */

import path from 'node:path';

import { buildClaudeArgv } from './jobs.js';
import { formatCost, formatDuration, isPlainObject, messageOf, oneLine } from './text.js';

/** 工具名（契约固定）。 */
export const TOOL_NAME = 'claude_cli';

/** 工具描述（契约 §2，逐字固定）。 */
export const TOOL_DESCRIPTION = '把一段开发任务委派给本机 Claude Code CLI（claude -p）执行，并把最终结果取回主任务；'
  + '执行过程中的思考、工具调用、命令输出可在会话页「Claude Code」视图实时查看。'
  + '长任务用 run_in_background=true，再用 job_output 取回。';

/** 工具返回结构（契约 §2：`{ text: string }`）。 */
export const TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string', description: '给主任务看的最终文本（含固定页脚）' },
  },
};

// @AI-Begin R7fK2 20261113 DSH
/**
 * 把工具返回值渲染成 DSH 内容块。
 * DSH 的 render 签名是 `(args, value)`：第一个参数是工具入参，第二个才是 execute 的返回值。
 * @param {unknown} _args 工具入参（未使用）。
 * @param {unknown} value 工具返回值 `{ text }`。
 * @returns {{ type: 'text', text: string }[]} 文本内容块。
 */
export function renderText(_args, value) {
  const text = isPlainObject(value) && typeof value.text === 'string' ? value.text : '';
  return [{ type: 'text', text }];
}
// @AI-End R7fK2 20261113 DSH

/** 工具入参 schema（`additionalProperties: false`，只有 `task` 必填）。 */
export const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['task'],
  properties: {
    task: { type: 'string', description: '任务书全文（越具体越好，可含验收标准）' },
    cwd: { type: 'string', description: '工作目录绝对路径；缺省用当前会话 cwd' },
    model: { type: 'string', description: '覆盖默认模型' },
    effort: {
      type: 'string',
      enum: ['low', 'medium', 'high', 'xhigh', 'max'],
      description: '覆盖默认 effort',
    },
    permissionMode: {
      type: 'string',
      enum: ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'],
      description: '覆盖默认权限模式',
    },
    // @AI-Begin Pz2Fr 20261116 Claude Code
    permissionRelay: {
      type: 'boolean',
      description: '开启后需要审批的工具会暂停并等主任务用 claude_cli_permission 审批',
    },
    // @AI-End Pz2Fr 20261116 Claude Code
    allowedTools: {
      type: 'array',
      items: { type: 'string' },
      description: '追加放行的工具名',
    },
    appendSystemPrompt: { type: 'string', description: '追加系统提示' },
    resume: { type: 'string', description: '续接 Claude 会话：session id 或 latest（latest → --continue）' },
    maxBudgetUsd: { type: 'number', description: '本次花费上限（美元）' },
    run_in_background: { type: 'boolean', description: '默认 false；true 时空闲返回 job id' },
    // @AI-Begin Bh7Du 20261203 Claude Code
    timeoutMs: { type: 'integer', description: '覆盖默认硬超时毫秒数；0 = 不限制（插件默认不限制）' },
    // @AI-End Bh7Du 20261203 Claude Code
  },
};
// @AI-End T1aB5 20261113 DSH

// @AI-Begin T2bC6 20261113 DSH
/**
 * 从 exec 上下文里取会话 cwd（不同 DSH 版本字段位置不完全一致，按优先级兜底）。
 * @param {object} exec 工具执行上下文。
 * @returns {string} 绝对路径；都没有则为 `process.cwd()`。
 */
function sessionCwdOf(exec) {
  const session = exec?.agent?.session ?? exec?.session ?? null;
  const candidates = [
    session?.cwd,
    session?.workspaceDir,
    session?.workingDirectory,
    exec?.cwd,
    exec?.agent?.cwd,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return path.resolve(candidate.trim());
  }
  return process.cwd();
}

/**
 * 取发起本次调用的 DSH 会话 id（`/state?sessionId=` 用它筛任务）。
 * @param {object} exec 工具执行上下文。
 * @returns {string} 会话 id，取不到为空串。
 */
function sessionIdOf(exec) {
  const session = exec?.agent?.session ?? exec?.session ?? null;
  const id = session?.id ?? exec?.sessionId;
  return typeof id === 'string' ? id : '';
}

/**
 * 合并入参与插件配置：**入参优先**，空值不覆盖默认。
 *
 * @param {unknown} rawArgs 工具入参。
 * @param {object} config 归一化后的插件配置。
 * @param {object} exec 工具执行上下文（用于 cwd / sessionId）。
 * @returns {object} 可交给 jobs.startJob 的入参。
 */
export function resolveArgs(rawArgs, config, exec) {
  const args = isPlainObject(rawArgs) ? rawArgs : {};
  const pickString = (value, fallback) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback);
  const allowedTools = Array.isArray(args.allowedTools)
    ? args.allowedTools.filter((item) => typeof item === 'string' && item.trim() !== '')
    : [];
  const maxBudgetUsd = Number(args.maxBudgetUsd);
  // @AI-Begin Ag5Ct 20261203 Claude Code
  // 只有入参真的提供了数值才覆盖配置（number 或非空数字字符串）；0 合法，表示不限制超时。
  // Number('') === 0，不能直接用 Number() 判定，否则空串会被误当成「显式要求不限制」。
  const rawTimeoutMs = args.timeoutMs;
  const hasTimeoutArg = (typeof rawTimeoutMs === 'number' && Number.isFinite(rawTimeoutMs))
    || (typeof rawTimeoutMs === 'string'
      && rawTimeoutMs.trim() !== ''
      && Number.isFinite(Number(rawTimeoutMs)));
  const timeoutMs = hasTimeoutArg
    ? Math.max(0, Math.floor(Number(rawTimeoutMs)))
    : config.timeoutMs;
  // @AI-End Ag5Ct 20261203 Claude Code

  return {
    task: typeof args.task === 'string' ? args.task : '',
    cwd: pickString(args.cwd, sessionCwdOf(exec)),
    model: pickString(args.model, config.model),
    effort: pickString(args.effort, config.effort),
    permissionMode: pickString(args.permissionMode, config.permissionMode),
    // @AI-Begin Qm6Yh 20261116 Claude Code
    // 工具入参优先：显式 false 可覆盖插件配置里的 true
    permissionRelay: args.permissionRelay === true
      || (args.permissionRelay !== false && config.permissionRelay === true),
    // @AI-End Qm6Yh 20261116 Claude Code
    permissionPrompts: config.permissionPrompts,
    allowedTools: allowedTools.length > 0 ? allowedTools : config.allowedTools,
    disallowedTools: config.disallowedTools,
    appendSystemPrompt: pickString(args.appendSystemPrompt, config.appendSystemPrompt),
    resume: pickString(args.resume, ''),
    maxBudgetUsd: Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0 ? maxBudgetUsd : config.maxBudgetUsd,
    // @AI-Begin Bh8Dv 20261203 Claude Code
    // timeoutMs 已在上面完成「入参是否提供数值」的判定：0 是合法值（不限制），不再回落配置。
    timeoutMs,
    // @AI-End Bh8Dv 20261203 Claude Code
    includePartialMessages: config.includePartialMessages,
    runInBackground: args.run_in_background === true,
  };
}
// @AI-End T2bC6 20261113 DSH

// @AI-Begin T3cD7 20261113 DSH
/**
 * 组装 `tools:` 一行（如 `Bash×2, Edit×1`）；没有工具调用返回空串。
 * @param {Map<string, number>} toolCounts 工具名 → 次数。
 * @returns {string} 一行摘要或空串。
 */
function formatToolCounts(toolCounts) {
  if (!(toolCounts instanceof Map) || toolCounts.size === 0) return '';
  const entries = Array.from(toolCounts.entries()).sort((left, right) => {
    if (right[1] !== left[1]) return right[1] - left[1];
    return left[0].localeCompare(right[0]);
  });
  return entries.map(([name, count]) => name + '×' + count).join(', ');
}

/**
 * 组装返回文本的固定页脚（`---` 之后的部分，CONTRACT §2）。
 * @param {{ id: string, claudeSessionId: string, model: string, permissionMode: string, numTurns: number, costUsd: number, durationMs: number, cwd: string, status: string }} summary JobSummary。
 * @param {Map<string, number>} toolCounts 工具调用统计。
 * @returns {string} 页脚文本。
 */
export function buildFooter(summary, toolCounts) {
  const session = summary.claudeSessionId !== '' ? summary.claudeSessionId : '未捕获';
  const model = summary.model !== '' ? summary.model : '默认';
  const cost = formatCost(summary.costUsd) !== '' ? formatCost(summary.costUsd) : '$0.0000';
  const lines = [
    '---',
    'session: ' + session,
    'job: ' + summary.id + '  （会话页「Claude Code」视图可看完整事件流）',
    'model: ' + model
      + ' · permission: ' + summary.permissionMode
      + ' · turns: ' + summary.numTurns
      + ' · cost: ' + cost
      + ' · duration: ' + formatDuration(summary.durationMs),
  ];
  const tools = formatToolCounts(toolCounts);
  if (tools !== '') lines.push('tools: ' + tools);
  lines.push('cwd: ' + summary.cwd);
  lines.push('status: ' + summary.status);
  // @AI-Begin Nv8Lc 20261116 Claude Code
  const pending = summary?.pendingPermission;
  if (pending && typeof pending.toolName === 'string' && pending.toolName !== '') {
    // @AI-Begin Py5tD 20261119 DSH
    lines.push('pending: ' + pending.toolName + '（可在面板上允许/拒绝，或用 claude_cli_permission 审批后继续）');
    // @AI-End Py5tD 20261119 DSH
  }
  // @AI-End Nv8Lc 20261116 Claude Code
  return lines.join('\n');
}

/**
 * 前台模式返回文本：正文 + 空行 + 固定页脚（CONTRACT §2）。
 *
 * @param {object} summary JobSummary。
 * @param {object | null} record 内部任务记录（取 resultText / toolCounts）。
 * @returns {string} 返回文本。
 */
export function buildResultText(summary, record) {
  const success = summary.status === 'completed';
  let body;
  if (success) {
    const resultText = typeof record?.resultText === 'string' ? record.resultText : '';
    body = resultText.trim() !== '' ? resultText.trimEnd() : '（Claude Code 没有返回文本结果）';
  } else {
    const reason = summary.error !== '' ? summary.error : '任务未完成（status: ' + summary.status + '）';
    body = 'Claude Code 执行失败：' + oneLine(reason, 400);
    // @AI-Begin Ci2Ev 20261203 Claude Code
    // 超时/取消时保留部分产出：正文追加「已产生的输出」一段，避免整段工作白跑
    if (summary.status === 'timeout' || summary.status === 'killed') {
      const partial = typeof record?.partialText === 'string' ? record.partialText.trimEnd() : '';
      body = body
        + '\n\n—— 已产生的输出（任务未完成，以下内容可能不完整）——\n'
        + (partial !== '' ? partial : '（没有已产生的输出）');
    }
    // @AI-End Ci2Ev 20261203 Claude Code
  }
  return body + '\n\n' + buildFooter(summary, record?.toolCounts);
}

/**
 * 后台模式返回文本（CONTRACT §2，三行固定结构）。
 * @param {object} summary JobSummary。
 * @returns {string} 返回文本。
 */
export function buildBackgroundText(summary) {
  return [
    '已在后台启动 Claude Code 任务：' + summary.id,
    'label: ' + summary.label,
    '会话页「Claude Code」视图可以看到实时事件流；用 job_output job_id="' + summary.id + '" 取回结果。',
  ].join('\n');
}

/**
 * 启动失败时的返回文本（还没拿到 JobSummary 时用）。
 * @param {string} reason 中文原因。
 * @returns {string} 返回文本。
 */
function buildFailureText(reason) {
  return 'Claude Code 执行失败：' + oneLine(reason, 400);
}
// @AI-End T3cD7 20261113 DSH

// @AI-Begin Ex8Nr 20261117 Claude Code
/**
 * 把我们的终态映射成宿主 jobs 的结果结构。
 *
 * @param {object | null} summary 我们任务的 JobSummary。
 * @param {object | null} record 内部任务记录（取最终文本）。
 * @returns {{ status: 'completed' | 'failed' | 'killed', detail?: string, result?: string }} 宿主结果。
 */
export function hostJobResultOf(summary, record) {
  const status = summary?.status;
  const detail = typeof summary?.error === 'string' && summary.error !== '' ? summary.error : '';
  if (status === 'completed') {
    const result = typeof record?.resultText === 'string' ? record.resultText : '';
    return result !== '' ? { status: 'completed', result } : { status: 'completed' };
  }
  if (status === 'killed' || status === 'timeout') {
    return detail !== '' ? { status: 'killed', detail } : { status: 'killed' };
  }
  return detail !== '' ? { status: 'failed', detail } : { status: 'failed' };
}
// @AI-End Ex8Nr 20261117 Claude Code

// @AI-Begin Dw2Mz 20261117 Claude Code
/**
 * 为委派任务创建宿主 jobs 桥接任务；宿主没有 `jobs` 服务或拿不到 live 会话 id 时直接跳过。
 *
 * 我们的 registry 没有事件订阅 API，这里用 `jobEvents(record, after)` 做增量轮询，
 * 任务结束时再冲刷一次，保证 text 不丢；本轮没有转发过任何 text 时才把结果文本放进
 * done 的 `{ result }`（转发过就由实时输出承担，避免宿主把同一段内容展示两遍）；
 * 定时器 unref，不会吊住事件循环。
 * 宿主侧 cancel 转成 `registry.cancelJob`；桥接的 `done` 始终跟随我们任务的结束兑现。
 *
 * @param {{
 *   dshJobs?: object,
 *   registry: object,
 *   job: object,
 *   done: Promise<object>,
 *   sessionId?: string,
 *   warn: (message: string) => void,
 * }} options 桥接依赖。
 * @returns {object | undefined} 宿主任务对象（仅便于排查；缺失或失败时为 undefined）。
 */
export function startHostBridge(options) {
  const { dshJobs, registry, job, done, sessionId, warn } = options ?? {};
  if (!dshJobs || typeof dshJobs.start !== 'function') return undefined;
  const owner = typeof sessionId === 'string' ? sessionId.trim() : '';
  // 没有 live 的 DSH 会话 id 就不桥接（宿主无法归属到会话）。
  if (owner === '') return undefined;
  const label = oneLine(job?.label ?? job?.task ?? '', 60);

  /**
   * 宿主作业体：订阅我们的增量事件并转换成宿主输出。
   * @param {object} handle 宿主提供的输出句柄。
   * @returns {{ cancel: (reason?: string) => object, done: Promise<object> }} 宿主契约。
   */
  const run = (handle) => {
    // @AI-Begin Rm4Qx 20261117 Claude Code
    /** 本轮桥接是否已通过 `handle.append` 转发过文本（决定 done 是否再带 result，避免宿主重复展示）。 */
    let appendedAny = false;
    // @AI-End Rm4Qx 20261117 Claude Code
    /** 安全追加输出：宿主通道异常不影响委派。 */
    const append = (text) => {
      if (typeof text !== 'string' || text === '' || typeof handle?.append !== 'function') return;
      try {
        handle.append(text);
        // @AI-Begin Zt8Vn 20261117 Claude Code
        appendedAny = true;
        // @AI-End Zt8Vn 20261117 Claude Code
      } catch {
        // 宿主输出通道异常时忽略
      }
    };
    /** 安全更新进度：宿主通道异常不影响委派。 */
    const progress = (text) => {
      if (typeof handle?.updateProgress !== 'function') return;
      try {
        handle.updateProgress(text);
      } catch {
        // 宿主机进度通道异常时忽略
      }
    };

    let lastSeq = 0;
    /** 把上次之后的新事件转发给宿主。 */
    const flush = () => {
      let slice;
      try {
        slice = registry.jobEvents(job, lastSeq);
      } catch {
        return;
      }
      for (const event of slice?.events ?? []) {
        lastSeq = event.seq;
        if (event.type === 'text') {
          append(event.text);
        } else if (event.type === 'tool_use') {
          const name = typeof event.name === 'string' && event.name !== '' ? event.name : '未知工具';
          progress('工具调用 ' + name);
        } else if (event.type === 'permission' && event.phase === 'request') {
          const name = typeof event.toolName === 'string' && event.toolName !== ''
            ? event.toolName
            : '未知工具';
          progress('等待审批 ' + name);
        }
        // @AI-Begin Hq7Tm 20261117 Claude Code
        // result 事件不再 append：最终文本已由桥接 done 的 { status: 'completed', result }
        // 交给宿主，且 result 通常与最后一段 text 相同，转发会造成宿主输出重复
        // （例如「在岗在岗」）；纯 result 无 text 的场景同样能从 done.result 拿到结果。
        // @AI-End Hq7Tm 20261117 Claude Code
      }
    };

    let timer = setInterval(flush, 250);
    if (typeof timer?.unref === 'function') timer.unref();
    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };

    // done 只跟随我们任务的结束兑现（成功/失败都兑现），绝不留下悬挂 Promise。
    const bridgeDone = Promise.resolve(done).then(
      (summary) => {
        stop();
        flush();
        // @AI-Begin Kp5Jd 20261117 Claude Code
        const outcome = hostJobResultOf(summary, job);
        // 已经实时转发过文本就不再带 result：宿主会把 append 的内容和 outcome.result 都展示出来，
        // 同一个词会出现两遍（实测「甲乙丙」显示两行）；纯结果场景（没有 text 事件）仍带 result。
        if (appendedAny && 'result' in outcome) delete outcome.result;
        return outcome;
        // @AI-End Kp5Jd 20261117 Claude Code
      },
      (error) => {
        stop();
        return { status: 'failed', detail: '等待任务结束失败：' + messageOf(error) };
      },
    );

    return {
      // 宿主侧取消 → 取消我们 registry 里的同一个任务（各管各的清理）。
      cancel: (reason) => {
        try {
          return registry.cancelJob(job.id, reason);
        } catch (error) {
          warn('取消宿主任务失败：' + messageOf(error));
          return { ok: false, reason: 'error' };
        }
      },
      done: bridgeDone,
    };
  };

  try {
    return dshJobs.start({ kind: 'claude-cli', label, owner, run });
  } catch (error) {
    warn('注册宿主任务失败（委派继续）：' + messageOf(error));
    return undefined;
  }
}
// @AI-End Dw2Mz 20261117 Claude Code

// @AI-Begin T4dE8 20261113 DSH
/**
 * 创建 `claude_cli` 工具定义。
 *
 * @param {{ registry: object, config: object, logger?: object | null, dshJobs?: object }} options 任务注册表与配置（`dshJobs` 为可选的宿主 jobs 服务）。
 * @returns {{
 *   name: string,
 *   description: string,
 *   parameters: object,
 *   output: { schema: object, render: (value: unknown) => { type: 'text', text: string }[] },
 *   isConcurrencySafe: () => boolean,
 *   execute: (args: object, exec: object) => Promise<{ text: string }>,
 * }} 工具定义。
 */
export function createClaudeCliTool(options) {
  const registry = options.registry;
  const config = options.config;
  const logger = options.logger ?? null;
  // @AI-Begin Bd3Hs 20261117 Claude Code
  const dshJobs = options.dshJobs;
  // @AI-End Bd3Hs 20261117 Claude Code

  /**
   * 记录一次工具侧异常（不抛给模型，但要可见）。
   * @param {string} message 中文说明。
   * @returns {void}
   */
  function warn(message) {
    if (logger === null || typeof logger.warn !== 'function') return;
    try {
      logger.warn('[dsh-claude-cli] ' + message);
    } catch {
      // 忽略 logger 自身异常
    }
  }

  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: TOOL_PARAMETERS,
    output: { schema: TEXT_OUTPUT_SCHEMA, render: renderText },
    isConcurrencySafe: () => false,

    /**
     * 执行工具调用。
     * @param {object} rawArgs 工具入参。
     * @param {object} [exec] 工具执行上下文（含 `signal`、`agent.session`）。
     * @returns {Promise<{ text: string }>} 返回文本。
     */
    async execute(rawArgs, exec = {}) {
      const args = isPlainObject(rawArgs) ? rawArgs : {};
      const signal = exec?.signal ?? null;

      if (typeof args.task !== 'string' || args.task.trim() === '') {
        return { text: buildFailureText('task 不能为空，请给出完整的任务书') };
      }
      if (signal?.aborted === true) {
        return { text: buildFailureText('调用已被中止，任务未启动') };
      }

      const resolved = resolveArgs(args, config, exec);
      // 让排查问题时能直接复制完整命令行（不含 shell 转义风险）。
      try {
        const argv = buildClaudeArgv(resolved);
        logger?.debug?.('[dsh-claude-cli] claude ' + argv.map((item) => JSON.stringify(item)).join(' '));
      } catch {
        // 调试日志失败不影响执行
      }

      let job;
      let done;
      try {
        const started = registry.startJob({
          args: resolved,
          cwd: resolved.cwd,
          ownerSessionId: sessionIdOf(exec),
        });
        job = started.job;
        done = started.done;
      } catch (error) {
        warn('启动任务失败：' + messageOf(error));
        return { text: buildFailureText('启动任务失败：' + messageOf(error)) };
      }

      const summary = registry.publicJob(job);
      // @AI-Begin Ce7Kq 20261117 Claude Code
      // 桥接宿主 jobs 服务：前台/后台都注册；任何失败只 warn，不影响委派本身。
      try {
        startHostBridge({ dshJobs, registry, job, done, sessionId: sessionIdOf(exec), warn });
      } catch (error) {
        warn('桥接宿主任务失败（委派继续）：' + messageOf(error));
      }
      // @AI-End Ce7Kq 20261117 Claude Code
      if (resolved.runInBackground === true) {
        return { text: buildBackgroundText(summary) };
      }

      // 前台模式：等 done，不忙轮询；abort 时取消任务。
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        try {
          registry.cancelJob(job.id);
        } catch (error) {
          warn('取消任务失败：' + messageOf(error));
        }
      };
      if (typeof signal?.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let finished;
      try {
        finished = await done;
      } catch (error) {
        warn('等待任务结束失败：' + messageOf(error));
        return { text: buildFailureText('等待任务结束失败：' + messageOf(error)) };
      } finally {
        if (typeof signal?.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      }

      const record = registry.getJob(job.id);
      if (aborted && finished.status !== 'killed' && finished.status !== 'failed') {
        finished = { ...finished, status: 'killed', error: '调用被中止，任务已取消' };
      }
      return { text: buildResultText(finished, record) };
    },
  };
}
// @AI-End T4dE8 20261113 DSH

// @AI-Begin Kt9Hd 20261116 Claude Code
/** 权限审批工具名（契约 §9 固定）。 */
export const PERMISSION_TOOL_NAME = 'claude_cli_permission';

/** 权限审批工具描述（契约 §9）。 */
// @AI-Begin Pd9mE 20261119 DSH
export const PERMISSION_TOOL_DESCRIPTION = '批准或拒绝某个委派任务正在等待的权限请求（claude_cli 任务暂停时使用；用户也可在 Claude Code 面板的待授权卡片上点允许/拒绝）。';
// @AI-End Pd9mE 20261119 DSH

/** 权限审批工具入参 schema。 */
export const PERMISSION_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['jobId', 'decision'],
  properties: {
    jobId: { type: 'string', description: '等待审批的任务 id（job_xxx）' },
    requestId: { type: 'string', description: '权限请求 id；省略时取该任务最早的待审批请求' },
    decision: { type: 'string', enum: ['allow', 'deny'], description: '批准或拒绝' },
    message: { type: 'string', description: '拒绝原因（拒绝时建议必填，会回传给 Claude）' },
  },
};

/**
 * 创建 `claude_cli_permission` 工具定义。
 *
 * @param {{ registry: object, config?: object, logger?: object | null, dshJobs?: object }} options 任务注册表与配置（`dshJobs` 仅为接口对齐，本工具不使用）。
 * @returns {{
 *   name: string,
 *   description: string,
 *   parameters: object,
 *   output: { schema: object, render: (value: unknown) => { type: 'text', text: string }[] },
 *   isConcurrencySafe: () => boolean,
 *   execute: (args: object, exec?: object) => Promise<{ text: string }>,
 * }} 工具定义。
 */
export function createPermissionTool(options) {
  const registry = options.registry;
  const logger = options.logger ?? null;

  /**
   * 记录一次工具侧异常（不抛给模型，但要可见）。
   * @param {string} message 中文说明。
   * @returns {void}
   */
  function warn(message) {
    if (logger === null || typeof logger.warn !== 'function') return;
    try {
      logger.warn('[dsh-claude-cli] ' + message);
    } catch {
      // 忽略 logger 自身异常
    }
  }

  return {
    name: PERMISSION_TOOL_NAME,
    description: PERMISSION_TOOL_DESCRIPTION,
    parameters: PERMISSION_TOOL_PARAMETERS,
    output: { schema: TEXT_OUTPUT_SCHEMA, render: renderText },
    isConcurrencySafe: () => false,

    /**
     * 执行审批。
     * @param {object} rawArgs 工具入参。
     * @param {object} [_exec] 工具执行上下文（本工具不使用）。
     * @returns {Promise<{ text: string }>} 返回文本。
     */
    async execute(rawArgs, _exec = {}) {
      const args = isPlainObject(rawArgs) ? rawArgs : {};
      const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
      if (jobId === '') return { text: '找不到任务：缺少 jobId' };

      const decision = args.decision === 'allow' ? 'allow' : args.decision === 'deny' ? 'deny' : '';
      if (decision === '') return { text: '权限审批失败：decision 必须是 allow 或 deny' };

      let record;
      try {
        record = registry.getJob(jobId);
      } catch (error) {
        warn('读取任务失败：' + messageOf(error));
        return { text: '权限审批失败：' + messageOf(error) };
      }
      if (!record) return { text: '找不到任务：' + jobId + '（可能已被清理）' };

      const pending = registry.publicJob(record)?.pendingPermission ?? null;
      const requestId = typeof args.requestId === 'string' && args.requestId.trim() !== ''
        ? args.requestId.trim()
        : (pending ? pending.requestId : '');
      if (requestId === '') return { text: '任务 ' + jobId + ' 当前没有等待中的权限请求' };

      const pendingMap = record.pendingPermissions instanceof Map ? record.pendingPermissions : null;
      const target = pendingMap ? pendingMap.get(requestId) : null;
      const toolName = target && typeof target.toolName === 'string'
        ? target.toolName
        : (pending && pending.requestId === requestId ? pending.toolName : '未知工具');
      const message = typeof args.message === 'string' ? args.message : '';

      const result = registry.resolvePermission(jobId, requestId, decision, message);
      if (result.ok !== true) {
        return { text: '权限审批失败：' + (result.error || '未知原因') };
      }
      return {
        text: decision === 'allow'
          ? '已批准 ' + toolName + '（' + jobId + '）；Claude 将继续执行'
          : '已拒绝 ' + toolName + '（' + jobId + '）；Claude 会收到拒绝原因',
      };
    },
  };
}
// @AI-End Kt9Hd 20261116 Claude Code
