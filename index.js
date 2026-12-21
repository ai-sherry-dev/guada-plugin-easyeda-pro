'use strict';

/**
 * 嘉立创EDA 专业版（EasyEDA Pro）— GuaDa 插件
 *
 * 形态（v0.1）：
 *   - 技能 ×1：官方 easyeda/easyeda-cli-skill 原样打包（SKILL.md + 检测脚本，Apache-2.0），
 *     注册时注入 GuaDa 宿主适配说明；
 *   - 工具 ×1：easyeda_status（只读）——定位 lceda-pro / easyeda-pro，查版本门槛，
 *     并探测桥接（doctor）、运行模式（mode query）与会话（session list）；
 *   - onStart 把检测到的 CLI 目录临时加入宿主 shell 的 PATH（run_command 子进程继承
 *     process.env），onStop / onUnload 还原。
 *
 * 所有实际读写/编排都交给宿主已有的 run_command + 官方 CLI，插件不包执行工具、
 * 不下载二进制、不注册 MCP。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getConfig } = require('./lib/config');
const { detectInstallations } = require('./lib/detect');
const { buildStatus } = require('./lib/status');
const { buildSkillDef } = require('./lib/skill');

const PLUGIN_ID = 'easyeda-pro';
const PLUGIN_NAME = '嘉立创EDA 专业版';
const VERSION = '0.1.1';
const SKILL_DIR_NAME = 'easyeda-cli';

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

class EasyEdaProPlugin {
  constructor() {
    this.manifest = {
      id: PLUGIN_ID,
      name: PLUGIN_NAME,
      version: VERSION,
      description: '通过嘉立创EDA专业版桌面客户端内置 CLI（lceda-pro / easyeda-pro）驱动原理图与 PCB 设计',
      author: 'ai-sherry-dev',
      category: 'user',
      icon: 'assets/icon.svg',
      apiVersion: 6,
    };
    this.ctx = null;
    this.pluginDir = null;
    this.dataDir = null;
    this._injectedPath = null;
  }

  // ── 生命周期 ──

  async apply(ctx) {
    this.ctx = ctx;
    this.pluginDir = (ctx && ctx.plugin && ctx.plugin.dir) || path.dirname(__filename);
    this.dataDir =
      (ctx && ctx.plugin && ctx.plugin.dataDir) || path.join(os.tmpdir(), PLUGIN_ID);
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
    } catch {
      /* 数据目录建不出来不阻塞注册 */
    }
    this.registerSkill(ctx);
    this.registerTools(ctx);
  }

  async onStart(ctx) {
    try {
      const config = await getConfig((this.ctx && this.ctx.config) || (ctx && ctx.config));
      const detected = await detectInstallations({ cliPath: config.cliPath, probe: false });
      if (detected.executable) {
        this.injectCliPath(path.dirname(detected.executable));
        this.log(
          'info',
          `easyeda-pro: detected ${detected.distribution} at ${detected.executable}; CLI dir added to host PATH`,
        );
      } else {
        this.log('info', 'easyeda-pro: no EasyEDA Pro CLI installation found');
      }
    } catch (error) {
      this.log('warn', `easyeda-pro: CLI detection on start failed: ${error.message}`);
    }
  }

  async onStop() {
    this.restoreCliPath();
  }

  async onUnload() {
    this.restoreCliPath();
  }

  // ── 注册 ──

  registerSkill(ctx) {
    if (!ctx || !ctx.skills || typeof ctx.skills.register !== 'function') return;
    const skillDir = path.join(this.pluginDir, 'skills', SKILL_DIR_NAME);
    if (!fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
      this.log('warn', `easyeda-pro: bundled skill not found at ${skillDir}`);
      return;
    }
    try {
      const def = buildSkillDef({
        skillDir,
        version: VERSION,
        author: 'EasyEDA (official easyeda-cli-skill); GuaDa port by ai-sherry-dev',
      });
      ctx.skills.register(def);
    } catch (error) {
      this.log('error', `easyeda-pro: register skill failed: ${error.message}`);
    }
  }

  registerTools(ctx) {
    if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') return;
    ctx.tools.register(this.toolStatus());
  }

  toolStatus() {
    return {
      name: 'easyeda_status',
      description:
        '检查本机嘉立创EDA专业版桌面客户端内置 CLI（lceda-pro / easyeda-pro）是否可用：定位可执行文件、发行版（国内版/国际版）、版本门槛（≥4.1.70，推荐≥4.1.118），并探测本地桥接（doctor）、运行模式（mode query）与现有编辑器会话（session list）。只读；使用 easyeda-cli 技能或任何 CLI 操作前先调用一次。',
      parameters: {
        timeout_ms: {
          type: 'number',
          required: false,
          description: '单次 CLI 探测超时（毫秒），默认 15000，范围 1000-60000',
        },
      },
      readOnly: true,
      dangerLevel: 'safe',
      exemptFromLargeResult: true,
      display: {
        icon: 'info',
        text: { executing: '检查嘉立创EDA CLI', completed: '嘉立创EDA CLI 检查完成' },
      },
      execute: async (args) => {
        const config = await getConfig(this.ctx && this.ctx.config);
        const timeoutMs = clampNumber(args && args.timeout_ms, 1000, 60000, 15000);
        const status = await buildStatus({ config, timeoutMs });
        return JSON.stringify(status, null, 2);
      },
    };
  }

  // ── PATH 适配 ──

  injectCliPath(dir) {
    if (!dir) return;
    const current = process.env.PATH || '';
    const parts = current.split(path.delimiter).filter(Boolean);
    const samePath = (a, b) =>
      process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    if (parts.some((p) => samePath(p.replace(/[\\/]+$/, ''), dir.replace(/[\\/]+$/, '')))) return;
    const value = current ? `${dir}${path.delimiter}${current}` : dir;
    this._injectedPath = { original: current, value };
    process.env.PATH = value;
  }

  restoreCliPath() {
    const injected = this._injectedPath;
    this._injectedPath = null;
    if (!injected) return;
    // 只有 PATH 仍是本插件注入后的值才还原，避免覆盖其它插件/宿主后续的修改
    if (process.env.PATH === injected.value) process.env.PATH = injected.original;
  }

  // ── 工具 ──

  log(level, message) {
    const logger = this.ctx && this.ctx.logger;
    if (logger && typeof logger[level] === 'function') {
      logger[level](message);
      return;
    }
    if (level === 'warn' || level === 'error') console.warn(message);
  }
}

module.exports = EasyEdaProPlugin;
module.exports.default = EasyEdaProPlugin;
