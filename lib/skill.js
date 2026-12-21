'use strict';

/**
 * 技能注册：读取插件内原样打包的官方 easyeda-cli SKILL.md，
 * 解析 frontmatter 并注入 GuaDa 宿主适配说明（不改上游文件本体）。
 */

const fs = require('node:fs');
const path = require('node:path');

const GUADA_PREFACE = [
  '> **GuaDa 宿主适配（由 easyeda-pro 插件注入，非上游原文）**',
  '>',
  '> - 开工先调用 `easyeda_status` 工具（只读）：定位 `lceda-pro` / `easyeda-pro`、检查版本门槛，并返回 `doctor` / `mode query` / `session list` 的结果；缺少客户端时会给出下一步指引。',
  '> - 本插件启用时会把检测到的 CLI 目录临时加入宿主 shell 的 PATH，`run_command` 里可直接用 `lceda-pro` / `easyeda-pro`；找不到时使用 `easyeda_status` 返回的绝对 `executable` 路径，或在插件设置里填写 `cliPath`。',
  '> - 多步编排（open → 多个 invoke → 导出 → close）直接用 `run_command` 跑 CLI 或脚本即可；`run_command` 前台超过 60 秒会自动转为后台并返回 job id，用 `work_read` / `work_list` / `work_stop` 跟进。',
  '> - Windows PowerShell 可能捕获不到 CLI 的 stdout：遇到空输出时改用 Git Bash，或在 PowerShell 里用 `| Out-String` / `Start-Process -Wait -RedirectStandardOutput`。',
  '> - 大段 JS 先写入工作区文件再走 `--code-file`（别塞进 `--code`）；长任务调大 `--timeout`；只关闭自己创建的 `origin: cli` 会话（`session close --session <id> --destroy`），不要关闭 `origin: user` 的会话。',
].join('\n');

function stripQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * 极简 YAML frontmatter 解析：支持 key: value、带引号的值，以及 > / >- / | / |- 块。
 */
function parseFrontmatter(raw) {
  const text = String(raw || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(text);
  if (!m) return { data: {}, body: text.trim() };
  const data = {};
  const lines = m[1].split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1];
    let value = kv[2].trim();
    if (value === '>' || value === '>-' || value === '|' || value === '|-') {
      const parts = [];
      i += 1;
      while (i < lines.length && /^\s+\S/.test(lines[i])) {
        parts.push(lines[i].trim());
        i += 1;
      }
      data[key] = value.startsWith('|') ? parts.join('\n') : parts.join(' ');
      continue;
    }
    data[key] = stripQuotes(value);
    i += 1;
  }
  return { data, body: m[2].trim() };
}

/**
 * 生成 ctx.skills.register 的入参。
 */
function buildSkillDef({ skillDir, version, author, preface = GUADA_PREFACE }) {
  const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const name = (data.name || '').trim().toLowerCase() || 'easyeda-cli';
  const description = (data.description || '').trim();
  const content = `${preface}\n\n${body}`;
  return {
    name,
    description,
    content,
    version,
    author,
    tags: ['easyeda', 'lceda', 'eda', 'schematic', 'pcb', 'cli'],
    resourceBase: { kind: 'directory', path: skillDir },
  };
}

module.exports = { GUADA_PREFACE, parseFrontmatter, buildSkillDef };
