// @AI-Begin X1aN7 20261113 DSH
/**
// @AI-Begin Ix4pW 20261118 Claude Code
// @AI-Begin Pi4Kc 20261203 Claude Code
 * dsh-claude-cli Host 入口：注册 `claude_cli` / `claude_cli_permission` 工具、8 条回环路由、技能手册与生命周期清理。
// @AI-End Pi4Kc 20261203 Claude Code
// @AI-End Ix4pW 20261118 Claude Code
 *
 * 契约要求（CONTRACT §7.5）：`apply` 必须**同步返回、不抛错**；`webServer` / `tools` / `skills`
 * 任一服务缺失时降级为 `logger.warn` + 跳过，插件本身不崩。
 *
 * @module dsh-claude-cli
 */

import { readFileSync } from 'node:fs';

import { createJobRegistry, normalizeConfig } from './lib/jobs.js';
import { buildRoutes } from './lib/routes.js';
// @AI-Begin Oh9Jb 20261203 Claude Code
import { createConfigManager } from './lib/config-edit.js';
// @AI-End Oh9Jb 20261203 Claude Code
// @AI-Begin Sk2mW 20261113 DSH
import { DELEGATION_SKILL, PARALLEL_DEV_SKILL } from './lib/skill.js';
// @AI-End Sk2mW 20261113 DSH
import { messageOf } from './lib/text.js';
// @AI-Begin Im3Rs 20261116 Claude Code
import { createClaudeCliTool, createPermissionTool } from './lib/tool.js';
// @AI-End Im3Rs 20261116 Claude Code

/** profile patch id / 日志前缀（契约固定）。 */
const PLUGIN_ID = 'claude-cli';

/** 包名（契约固定）。 */
const PLUGIN_NAME = 'dsh-claude-cli';

/**
 * 读取同目录 package.json 的版本号（打包后路径可能变，失败回落 `0.0.0`）。
 * @returns {string} 版本号。
 */
function readPluginVersion() {
  try {
    const url = new URL('./package.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(url, 'utf8'));
    return typeof parsed.version === 'string' && parsed.version !== '' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** 插件版本（模块加载时解析一次）。 */
const PLUGIN_VERSION = readPluginVersion();
// @AI-End X1aN7 20261113 DSH

// @AI-Begin X2bP8 20261113 DSH
/**
 * 注册一个 effect：有 `ctx.effect` 就用它包（行卸载时自动执行 dispose），否则直接执行。
 * @param {object} ctx Host 上下文。
 * @param {() => unknown} fn effect 体（返回 dispose）。
 * @param {string} label 日志用标签。
 * @returns {unknown} effect 的返回值。
 */
function runEffect(ctx, fn, label) {
  if (typeof ctx?.effect === 'function') return ctx.effect(fn, label);
  return fn();
}

/**
 * 安全告警：logger 缺失或自身抛错都不影响主流程。
 * @param {object | null} logger cordis logger。
 * @param {string} message 中文说明。
 * @returns {void}
 */
function warn(logger, message) {
  if (logger === null || typeof logger?.warn !== 'function') return;
  try {
    logger.warn('[dsh-claude-cli] ' + message);
  } catch {
    // 忽略 logger 自身异常
  }
}

/**
 * 注册 `claude_cli` 工具（`ctx.tools` 缺失时降级）。
 * @param {object} ctx Host 上下文。
 * @param {object} registry 任务注册表。
 * @param {object} config 归一化配置。
 * @param {object | null} logger cordis logger。
 * @param {object | undefined} dshJobs 宿主 jobs 服务（可选，缺失时跳过桥接）。
 * @returns {void}
 */
// @AI-Begin Ty6Bc 20261117 Claude Code
function registerTool(ctx, registry, config, logger, dshJobs) {
// @AI-End Ty6Bc 20261117 Claude Code
  if (typeof ctx?.tools?.register !== 'function') {
    warn(logger, 'ctx.tools.register 不可用，跳过工具注册');
    return;
  }
  runEffect(
    ctx,
    () => {
      try {
        // @AI-Begin Uj5Nd 20261117 Claude Code
        const dispose = ctx.tools.register(createClaudeCliTool({ registry, config, logger, dshJobs }));
        // @AI-End Uj5Nd 20261117 Claude Code
        if (typeof logger?.info === 'function') logger.info('dsh-claude-cli: 已注册工具 claude_cli');
        return dispose;
      } catch (error) {
        warn(logger, '工具 claude_cli 注册失败（已跳过）：' + messageOf(error));
        return () => {};
      }
    },
    PLUGIN_ID + ': claude_cli 工具',
  );
  // @AI-Begin Rg7Tn 20261116 Claude Code
  runEffect(
    ctx,
    () => {
      try {
        // @AI-Begin Vc9Lx 20261117 Claude Code
        const dispose = ctx.tools.register(createPermissionTool({ registry, config, logger, dshJobs }));
        // @AI-End Vc9Lx 20261117 Claude Code
        if (typeof logger?.info === 'function') {
          logger.info('dsh-claude-cli: 已注册工具 claude_cli_permission');
        }
        return dispose;
      } catch (error) {
        warn(logger, '工具 claude_cli_permission 注册失败（已跳过）：' + messageOf(error));
        return () => {};
      }
    },
    PLUGIN_ID + ': claude_cli_permission 工具',
  );
  // @AI-End Rg7Tn 20261116 Claude Code
}

/**
// @AI-Begin Iy7nQ 20261118 Claude Code
// @AI-Begin Qj7Ld 20261203 Claude Code
 * 注册 8 条回环路由（`ctx.webServer` 缺失时降级）。
// @AI-End Qj7Ld 20261203 Claude Code
// @AI-End Iy7nQ 20261118 Claude Code
 * @param {object} ctx Host 上下文。
 * @param {object} registry 任务注册表。
 * @param {object} config 归一化配置。
 * @param {{ name: string, version: string }} plugin 插件身份。
 * @param {object | null} logger cordis logger。
// @AI-Begin Rk2Me 20261203 Claude Code
 * @param {object} configManager 配置管理器（设置页读写 cordis.patch.yml）。
// @AI-End Rk2Me 20261203 Claude Code
 * @returns {void}
 */
// @AI-Begin Sl8Nf 20261203 Claude Code
function registerRoutes(ctx, registry, config, plugin, logger, configManager) {
// @AI-End Sl8Nf 20261203 Claude Code
  if (typeof ctx?.webServer?.register !== 'function') {
    warn(logger, 'ctx.webServer.register 不可用，跳过路由注册（面板将无法读取状态）');
    return;
  }
  // @AI-Begin Tm3Og 20261203 Claude Code
  for (const route of buildRoutes({ registry, config, plugin, configManager })) {
  // @AI-End Tm3Og 20261203 Claude Code
    runEffect(
      ctx,
      () => {
        try {
          return ctx.webServer.register(route);
        } catch (error) {
          warn(logger, '路由 ' + route.path + ' 注册失败（已跳过）：' + messageOf(error));
          return () => {};
        }
      },
      PLUGIN_ID + ': ' + route.path + ' 路由',
    );
  }
}

// @AI-Begin Sk5rQ 20261113 DSH
/**
 * 插件自带的技能清单：委派规程 + 并行开发编排（后者从 dsh-claude-delegate 移植）。
 * @type {Array<{ name: string, description: string, whenToUse?: string, source?: string, content: string[] }>}
 */
const PLUGIN_SKILLS = [DELEGATION_SKILL, PARALLEL_DEV_SKILL];
// @AI-End Sk5rQ 20261113 DSH

// @AI-Begin Sk3nX 20261113 DSH
/**
 * 逐个注册技能手册（`ctx.skills` 缺失时降级；单个技能失败不影响其它技能）。
 * @param {object} ctx Host 上下文。
 * @param {object | null} logger cordis logger。
 * @returns {void}
 */
function registerSkills(ctx, logger) {
  if (typeof ctx?.skills?.register !== 'function') {
    warn(logger, 'ctx.skills.register 不可用，跳过技能注册');
    return;
  }
  for (const skill of PLUGIN_SKILLS) {
    runEffect(
      ctx,
      () => {
        try {
          const dispose = ctx.skills.register(skill);
          if (typeof logger?.info === 'function') {
            logger.info('dsh-claude-cli: 已注册技能 ' + skill.name);
          }
          return dispose;
        } catch (error) {
          warn(logger, '技能 ' + skill.name + ' 注册失败（已跳过）：' + messageOf(error));
          return () => {};
        }
      },
      PLUGIN_ID + ': 技能 ' + skill.name,
    );
  }
}
// @AI-End Sk3nX 20261113 DSH
// @AI-End X2bP8 20261113 DSH

// @AI-Begin X3cQ9 20261113 DSH
/**
 * 插件依赖的 Host 服务（契约要求）。
 * @type {string[]}
 */
export const inject = ['tools', 'webServer', 'skills'];

/**
 * 插件入口：同步装配工具、路由、技能与生命周期清理，永不抛错。
 *
 * @param {object} ctx Host 上下文（`tools` / `webServer` / `skills` / `logger` / `effect`）。
 * @param {unknown} [config] 来自 `cordis.patch.yml` 的插件配置。
 * @returns {void}
 */
export function apply(ctx, config) {
  const logger = ctx?.logger ?? null;
  try {
    const normalized = normalizeConfig(config, logger);
    const registry = createJobRegistry({ config: normalized, logger });
    const plugin = { name: PLUGIN_NAME, version: PLUGIN_VERSION };
    // @AI-Begin Un5Ph 20261203 Claude Code
    // 设置页通过 Host 的 configEditor 写回 cordis.patch.yml；服务缺失时自动降级为只读。
    const configManager = createConfigManager({ ctx, currentConfig: normalized, logger });
    // @AI-End Un5Ph 20261203 Claude Code

    // @AI-Begin Hq4Vt 20261117 Claude Code
    // 宿主 jobs 服务是可选依赖（不写进 inject）：缺失时插件行为保持不变，读取失败也只 warn。
    let dshJobs;
    try {
      dshJobs = typeof ctx?.get === 'function' ? ctx.get('jobs') : undefined;
    } catch (error) {
      warn(logger, '读取宿主 jobs 服务失败（跳过桥接）：' + messageOf(error));
    }
    // @AI-End Hq4Vt 20261117 Claude Code

    // @AI-Begin Mn8Kz 20261117 Claude Code
    registerTool(ctx, registry, normalized, logger, dshJobs);
    // @AI-End Mn8Kz 20261117 Claude Code
    // @AI-Begin Vo9Qi 20261203 Claude Code
    registerRoutes(ctx, registry, normalized, plugin, logger, configManager);
    // @AI-End Vo9Qi 20261203 Claude Code
    // @AI-Begin Sk6sT 20261113 DSH
    registerSkills(ctx, logger);
    // @AI-End Sk6sT 20261113 DSH

    runEffect(
      ctx,
      () => () => {
        try {
          registry.shutdown();
        } catch (error) {
          warn(logger, '卸载时取消任务失败：' + messageOf(error));
        }
      },
      PLUGIN_ID + ': 生命周期',
    );
  } catch (error) {
    // apply 契约：同步返回且不抛错；初始化失败也要留痕。
    warn(logger, '插件初始化失败：' + messageOf(error));
  }
}
// @AI-End X3cQ9 20261113 DSH
