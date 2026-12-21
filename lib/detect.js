'use strict';

/**
 * 客户端 / CLI 探测：官方 easyeda/easyeda-cli-skill 的
 * scripts/detect-easyeda-cli.{sh,ps1} 的 Node 移植（压缩版）。
 *
 * 只认内置 CLI 的可执行文件名：
 *   lceda-pro   -> 国内版（嘉立创EDA专业版）
 *   easyeda-pro -> 国际版（EasyEDA Pro）
 * 旧标准版 lceda.exe / easyeda.exe 6.x 不在考虑范围内。
 *
 * 输出字段与官方检测脚本的 JSON 对齐，供 easyeda_status 工具使用。
 */

const fs = require('node:fs');
const os = require('node:os');
const { runCli } = require('./cli');

const SKILL_NAME = 'easyeda-cli';
const MIN_CLI_VERSION = '4.1.70';
const RECOMMENDED_CLI_VERSION = '4.1.118';
const DEFAULT_PROBE_TIMEOUT_MS = 15000;
const MAX_PROBE = 8;
const DISTRIBUTIONS = ['lceda-pro', 'easyeda-pro'];

function lower(value) {
  return String(value || '').toLowerCase();
}

function baseName(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function dirOf(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (idx > 0) return s.slice(0, idx);
  if (idx === 0) return s[0];
  return '';
}

function installDirOf(executable) {
  const m = /^(.*?)\.app[\\/]Contents[\\/]MacOS[\\/]/i.exec(String(executable || ''));
  if (m) return `${m[1]}.app`;
  return dirOf(executable);
}

function classifyExe(p) {
  let b = lower(baseName(p));
  if (b.endsWith('.exe')) b = b.slice(0, -4);
  if (b === 'lceda-pro') return 'lceda-pro';
  if (b === 'easyeda-pro') return 'easyeda-pro';
  return '';
}

function classifyAppImage(p) {
  let b = lower(baseName(p));
  if (/unins|server|sim/.test(b)) return '';
  if (b.endsWith('.appimage')) b = b.slice(0, -'.appimage'.length);
  if (/^lceda-pro($|[-_.])/.test(b)) return 'lceda-pro';
  if (/^easyeda-pro($|[-_.])/.test(b)) return 'easyeda-pro';
  return '';
}

function editionOf(distribution) {
  if (distribution === 'lceda-pro') return 'mainland';
  if (distribution === 'easyeda-pro') return 'international';
  return 'unknown';
}

function productOf(distribution) {
  if (distribution === 'lceda-pro') return 'JLCEDA Pro';
  return 'EasyEDA Pro';
}

function parseVersionParts(value) {
  return (String(value || '').match(/\d+/g) || []).map(Number);
}

/** 返回 -1 / 0 / 1（a < b / a == b / a > b），按数字段比较。 */
function compareVersions(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function versionAtLeast(version, minimum) {
  if (!version || !minimum) return false;
  return compareVersions(version, minimum) >= 0;
}

/**
 * 解析 `<exe> --help` 输出：检测是否像 CLI 帮助，抽头部版本行与版本号。
 */
function parseHelpOutput(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const hasUsage = lines.some((line) => /^(Usage:|Commands:)/.test(line));
  const first12 = lines.slice(0, 12);
  let header =
    first12.find((line) => /(JLCEDA|EasyEDA|EASYEDA)[^0-9]*[0-9]/i.test(line)) || '';
  if (!header) header = lines.find((line) => line.trim().length > 0) || '';
  header = header.trim();
  let version = '';
  const m = /\s+([0-9][0-9A-Za-z._-]*)\s*$/.exec(header);
  if (m && m[1] !== header) version = m[1];
  return { hasUsage, header, version };
}

async function probeExecutable(executable, options = {}) {
  const { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, runCliImpl = runCli } = options;
  let res;
  try {
    res = await runCliImpl(executable, ['--help'], { timeoutMs });
  } catch (error) {
    return {
      cliCapable: false,
      version: '',
      header: '',
      error: String((error && error.message) || error),
    };
  }
  const out = `${(res && res.stdout) || ''}${res && res.stderr ? `\n${res.stderr}` : ''}`;
  const parsed = parseHelpOutput(out);
  if (res && res.ok && res.exitCode === 0 && parsed.hasUsage) {
    return { cliCapable: true, version: parsed.version, header: parsed.header, error: '' };
  }
  const firstLine = out.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const detail = res && res.timedOut ? ' (timeout)' : '';
  return {
    cliCapable: false,
    version: '',
    header: '',
    error: firstLine || `probe failed (exit ${res ? res.exitCode : 'unknown'})${detail}`,
  };
}

// ── 候选路径收集 ────────────────────────────────────────────────────────────

function isFile(fsImpl, p) {
  try {
    if (!p) return false;
    if (!fsImpl.existsSync(p)) return false;
    return fsImpl.statSync(p).isFile();
  } catch {
    return false;
  }
}

function joinp(platform, ...parts) {
  const sep = platform === 'win32' ? '\\' : '/';
  const cleaned = parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .map((p, i) =>
      i === 0
        ? String(p).replace(/[\\/]+$/, '')
        : String(p).replace(/^[\\/]+|[\\/]+$/g, ''),
    );
  return cleaned.join(sep);
}

function pathDirs(env, platform) {
  const raw = String((env && (env.PATH || env.Path || env.path)) || '');
  const sep = platform === 'win32' ? ';' : ':';
  return raw
    .split(sep)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

function resolveOnPath(command, { platform, env, fsImpl }) {
  const extras = platform === 'win32' && !/\.exe$/i.test(command) ? ['.exe', ''] : [''];
  for (const dir of pathDirs(env, platform)) {
    for (const ext of extras) {
      const candidate = joinp(platform, dir, command + ext);
      if (isFile(fsImpl, candidate)) return candidate;
    }
  }
  return '';
}

function windowsKnownCandidates({ platform, env }) {
  const out = [];
  const roots = [];
  roots.push(env.ProgramFiles || 'C:\\Program Files');
  if (env['ProgramFiles(x86)']) roots.push(env['ProgramFiles(x86)']);
  if (env.LOCALAPPDATA) roots.push(joinp(platform, env.LOCALAPPDATA, 'Programs'));
  else if (env.USERPROFILE) roots.push(joinp(platform, env.USERPROFILE, 'AppData', 'Local', 'Programs'));

  for (const root of roots) {
    for (const exe of DISTRIBUTIONS) {
      out.push({ source: 'known-dir', path: joinp(platform, root, exe, `${exe}.exe`), distribution: exe });
      out.push({ source: 'known-dir', path: joinp(platform, root, 'JLCEDA Pro', `${exe}.exe`), distribution: exe });
      out.push({ source: 'known-dir', path: joinp(platform, root, 'EasyEDA Pro', `${exe}.exe`), distribution: exe });
    }
  }
  return out;
}

function readdir(fsImpl, dir) {
  try {
    const entries = fsImpl.readdirSync(dir);
    return entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
  } catch {
    return [];
  }
}

function macCandidates({ platform, env, fsImpl }) {
  const out = [];
  const bases = ['/Applications', env.HOME ? joinp(platform, env.HOME, 'Applications') : ''].filter(Boolean);
  for (const base of bases) {
    for (const name of readdir(fsImpl, base)) {
      if (!/\.app$/i.test(name)) continue;
      const app = joinp(platform, base, name);
      const exeNames = [];
      try {
        const plist = fsImpl.readFileSync(joinp(platform, app, 'Contents', 'Info.plist'), 'utf8');
        const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
        if (m && m[1].trim()) exeNames.push(m[1].trim());
      } catch {
        /* plist 不存在时只按固定名探测 */
      }
      exeNames.push('lceda-pro', 'easyeda-pro', 'LCEDA-Pro', 'EasyEDA-Pro');
      const seen = new Set();
      for (const exeName of exeNames) {
        const key = lower(exeName);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const dist = classifyExe(exeName);
        if (!dist) continue;
        out.push({
          source: 'app-bundle',
          path: joinp(platform, app, 'Contents', 'MacOS', exeName),
          distribution: dist,
        });
      }
    }
  }
  const fixed = [
    '/usr/local/bin/lceda-pro',
    '/usr/local/bin/easyeda-pro',
    '/opt/homebrew/bin/lceda-pro',
    '/opt/homebrew/bin/easyeda-pro',
  ];
  if (env.HOME) {
    fixed.push(joinp(platform, env.HOME, '.local/bin/lceda-pro'));
    fixed.push(joinp(platform, env.HOME, '.local/bin/easyeda-pro'));
  }
  for (const p of fixed) out.push({ source: 'known-dir', path: p, distribution: classifyExe(p) });
  return out;
}

function linuxCandidates({ platform, env, fsImpl }) {
  const out = [];
  const fixed = [
    '/opt/lceda-pro/lceda-pro',
    '/opt/easyeda-pro/easyeda-pro',
    '/opt/JLCEDA Pro/lceda-pro',
    '/opt/EasyEDA Pro/easyeda-pro',
    '/usr/lib/lceda-pro/lceda-pro',
    '/usr/lib/easyeda-pro/easyeda-pro',
    '/usr/bin/lceda-pro',
    '/usr/bin/easyeda-pro',
    '/usr/local/bin/lceda-pro',
    '/usr/local/bin/easyeda-pro',
  ];
  if (env.HOME) {
    fixed.push(joinp(platform, env.HOME, '.local/bin/lceda-pro'));
    fixed.push(joinp(platform, env.HOME, '.local/bin/easyeda-pro'));
  }
  for (const p of fixed) out.push({ source: 'known-dir', path: p, distribution: classifyExe(p) });

  // .desktop launchers 是自定义安装目录最可靠的线索
  const appDirs = [
    env.HOME ? joinp(platform, env.HOME, '.local/share/applications') : '',
    '/usr/share/applications',
    '/usr/local/share/applications',
  ].filter(Boolean);
  for (const dir of appDirs) {
    for (const name of readdir(fsImpl, dir)) {
      if (!/\.desktop$/i.test(name)) continue;
      let text = '';
      try {
        text = fsImpl.readFileSync(joinp(platform, dir, name), 'utf8');
      } catch {
        continue;
      }
      const line =
        text.split(/\r?\n/).find((l) => /^(Exec|TryExec)\s*=/i.test(l.trim())) || '';
      if (!/lceda-pro|easyeda-pro/i.test(line)) continue;
      let cmd = line.slice(line.indexOf('=') + 1).trim().replace(/%[fFuUdDnNickvm]/g, '');
      const tokens = cmd.split(/\s+/).filter(Boolean);
      while (tokens.length && (/^env$/.test(tokens[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))) {
        tokens.shift();
      }
      cmd = (tokens[0] || '').replace(/^"|"$/g, '');
      if (!cmd) continue;
      if (/^[\\/]/.test(cmd)) {
        const dist = classifyExe(cmd);
        if (dist) out.push({ source: 'desktop-file', path: cmd, distribution: dist });
      } else {
        const hit = resolveOnPath(cmd, { platform, env, fsImpl });
        const dist = classifyExe(cmd) || classifyExe(hit);
        if (hit && dist) out.push({ source: 'desktop-file', path: hit, distribution: dist });
      }
    }
  }

  // AppImage 常被丢在用户目录
  const imgDirs = [
    env.HOME ? joinp(platform, env.HOME, 'Applications') : '',
    env.HOME ? joinp(platform, env.HOME, 'Downloads') : '',
    env.HOME ? joinp(platform, env.HOME, 'Desktop') : '',
    '/opt',
  ].filter(Boolean);
  for (const dir of imgDirs) {
    for (const name of readdir(fsImpl, dir)) {
      if (!/\.appimage$/i.test(name)) continue;
      const dist = classifyAppImage(name);
      if (!dist) continue;
      out.push({ source: 'appimage', path: joinp(platform, dir, name), distribution: dist });
    }
  }
  return out;
}

function isWsl(fsImpl) {
  try {
    return /microsoft/i.test(fsImpl.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

function wslCandidates({ platform, env }) {
  const out = [];
  const roots = ['/mnt/c/Program Files', '/mnt/c/Program Files (x86)'];
  for (const root of roots) {
    for (const exe of DISTRIBUTIONS) {
      out.push({ source: 'wsl-windows', path: joinp(platform, root, exe, `${exe}.exe`), distribution: exe });
      out.push({ source: 'wsl-windows', path: joinp(platform, root, 'JLCEDA Pro', `${exe}.exe`), distribution: exe });
      out.push({ source: 'wsl-windows', path: joinp(platform, root, 'EasyEDA Pro', `${exe}.exe`), distribution: exe });
    }
  }
  const user = env.USER || env.LOGNAME || '';
  if (user) {
    for (const exe of DISTRIBUTIONS) {
      out.push({
        source: 'wsl-windows',
        path: joinp(platform, `/mnt/c/Users/${user}/AppData/Local/Programs`, exe, `${exe}.exe`),
        distribution: exe,
      });
    }
  }
  return out;
}

function collectCandidates(options = {}) {
  const {
    cliPath = '',
    platform = process.platform,
    env = process.env,
    fsImpl = fs,
  } = options;
  const raw = [];
  const warnings = [];

  const configured = String(cliPath || '').trim();
  if (configured) {
    const bare = !/[\\/]/.test(configured);
    let resolved = '';
    if (bare) {
      resolved = resolveOnPath(configured, { platform, env, fsImpl });
    } else {
      const withExe = platform === 'win32' && !/\.exe$/i.test(configured) ? `${configured}.exe` : configured;
      if (isFile(fsImpl, withExe)) resolved = withExe;
      else if (isFile(fsImpl, configured)) resolved = configured;
    }
    if (resolved) {
      let distribution = classifyExe(resolved);
      if (!distribution) {
        const b = lower(baseName(resolved));
        if (b.includes('lceda')) distribution = 'lceda-pro';
        else if (b.includes('easyeda')) distribution = 'easyeda-pro';
      }
      raw.push({ source: 'config', path: resolved, distribution });
    } else {
      warnings.push(`Configured cliPath was not found: ${configured}`);
    }
  }

  for (const cmd of DISTRIBUTIONS) {
    const hit = resolveOnPath(cmd, { platform, env, fsImpl });
    if (hit) raw.push({ source: 'path', path: hit, distribution: cmd });
  }

  if (platform === 'win32') raw.push(...windowsKnownCandidates({ platform, env }));
  else if (platform === 'darwin') raw.push(...macCandidates({ platform, env, fsImpl }));
  else {
    raw.push(...linuxCandidates({ platform, env, fsImpl }));
    if (isWsl(fsImpl)) raw.push(...wslCandidates({ platform, env }));
  }

  const out = [];
  const seen = new Set();
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  for (const item of raw) {
    if (!item || !item.path) continue;
    // 显式 cliPath 允许非标准文件名；自动发现的候选必须能识别发行版
    if (!item.distribution && item.source !== 'config') continue;
    // 统一输出正斜杠路径（与官方检测脚本的 cygpath -m 输出一致，JSON/参数里更安全）
    const normalized = String(item.path).replace(/\\/g, '/');
    const name = lower(baseName(normalized));
    if (/^unins|uninstall|server|sim\.exe$/.test(name)) continue;
    if (!isFile(fsImpl, normalized)) continue;
    const key = caseInsensitive ? lower(normalized) : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ source: item.source, path: normalized, distribution: item.distribution });
  }
  return { candidates: out, warnings };
}

// ── 探测 + 选择 ─────────────────────────────────────────────────────────────

function normalizeArch(arch) {
  const a = lower(arch);
  if (a === 'x86_64' || a === 'amd64' || a === 'x64') return 'x64';
  if (a === 'aarch64' || a === 'arm64') return 'arm64';
  if (a === 'i386' || a === 'i686' || a === 'x86' || a === 'ia32') return 'x86';
  return a || 'unknown';
}

function readBuildId(fsImpl, installDir) {
  if (!installDir) return '';
  try {
    const sep = installDir.includes('\\') ? '\\' : '/';
    const file = `${installDir.replace(/[\\/]+$/, '')}${sep}version`;
    const text = fsImpl.readFileSync(file, 'utf8');
    return String(text || '').split(/\r?\n/)[0].trim();
  } catch {
    return '';
  }
}

function installationRecord(candidate, extra) {
  const distribution = candidate.distribution || '';
  return {
    distribution,
    edition: editionOf(distribution),
    product: productOf(distribution),
    command: distribution,
    installDir: installDirOf(candidate.path),
    executable: candidate.path,
    onPath: candidate.source === 'path',
    cliCapable: null,
    probed: false,
    version: '',
    buildId: '',
    versionSource: 'unknown',
    versionHeader: '',
    probeError: '',
    source: candidate.source,
    ...extra,
  };
}

function pickBetter(candidate, current) {
  if (!current) return candidate;
  const candCli = candidate.cliCapable === true;
  const curCli = current.cliCapable === true;
  if (candCli && !curCli) return candidate;
  if (candCli && curCli && compareVersions(candidate.version, current.version) > 0) return candidate;
  return current;
}

/**
 * 探测并选择安装。字段与官方 detect-easyeda-cli.{sh,ps1} 的 JSON 输出对齐。
 */
async function detectInstallations(options = {}) {
  const {
    cliPath = '',
    probe = true,
    probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    maxProbe = MAX_PROBE,
    platform = process.platform,
    env = process.env,
    fsImpl = fs,
    osArch = os.arch(),
    runCliImpl = runCli,
    now = () => new Date().toISOString(),
  } = options;

  const { candidates, warnings: preWarnings } = collectCandidates({ cliPath, platform, env, fsImpl });
  const osName = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux';
  const wsl = platform === 'linux' && isWsl(fsImpl);

  const installations = [];
  let probedCount = 0;
  for (const candidate of candidates) {
    const record = installationRecord(candidate, {});
    if (probe && probedCount < maxProbe) {
      probedCount += 1;
      const result = await probeExecutable(candidate.path, {
        timeoutMs: probeTimeoutMs,
        runCliImpl,
      });
      record.cliCapable = result.cliCapable;
      record.probed = true;
      record.version = result.version;
      record.versionHeader = result.header;
      record.probeError = result.error;
      if (result.version) record.versionSource = 'help';
    } else if (probe) {
      record.probeError = 'skipped probe (too many candidates)';
    }
    record.buildId = readBuildId(fsImpl, record.installDir);
    if (!record.version && record.buildId) record.versionSource = 'version-file-only';
    installations.push(record);
  }

  let bestPath = null;
  let bestAny = null;
  for (const inst of installations) {
    bestAny = pickBetter(inst, bestAny);
    if (inst.onPath) bestPath = pickBetter(inst, bestPath);
  }

  const pathFallback = !!(
    bestPath &&
    bestPath.cliCapable === false &&
    bestAny &&
    bestAny.cliCapable === true
  );

  // 显式配置的 cliPath 优先（探测可用或未探测时）；探测失败才回退到自动选择
  const configured = installations.find((inst) => inst.source === 'config');
  const configuredUsable =
    configured && (configured.cliCapable === true || configured.cliCapable === null);

  let selected = null;
  let selectedReason = '';
  if (configuredUsable) {
    selected = configured;
    selectedReason = 'configured cliPath';
  } else if (bestPath && !pathFallback) {
    selected = bestPath;
    selectedReason = 'on PATH';
  } else if (bestAny) {
    selected = bestAny;
    selectedReason = 'highest version (not on PATH)';
  } else if (installations.length > 0) {
    selected = installations[0];
    selectedReason = 'first candidate (not verified)';
  }

  const ok = installations.length > 0;
  const cliDists = new Set(
    installations.filter((i) => i.cliCapable === true).map((i) => i.distribution),
  );
  const ambiguous = cliDists.size > 1;
  const anyNotOnPath = installations.some((i) => !i.onPath);
  const anyOld = installations.some(
    (i) => i.cliCapable === true && i.version && !versionAtLeast(i.version, MIN_CLI_VERSION),
  );

  const warnings = [...preWarnings];
  if (!ok) {
    warnings.push(
      'No EasyEDA Pro CLI installation found. Install the desktop client v4.1.70 or newer ' +
        '(lceda.cn for the mainland edition, easyeda.com for the international edition), then retry.',
    );
  }
  if (anyNotOnPath && !bestPath) {
    warnings.push(
      'The client is installed but not on PATH. Use the absolute executable path, or add the install directory to PATH.',
    );
  }
  if (pathFallback) {
    warnings.push(
      `The PATH entry '${bestPath.executable}' failed its --help probe` +
        `${bestPath.probeError ? ` (${bestPath.probeError})` : ''}; selected a working installation ` +
        `that is not on PATH: '${selected.distribution}' (${selected.executable}). ` +
        'Use the absolute executable path, or fix or remove the broken PATH entry.',
    );
  }
  if (ambiguous) {
    warnings.push(
      'Both lceda-pro (mainland) and easyeda-pro (international) are available. ' +
        'Ask the user which edition to drive; do not mix sessions from different editions.',
    );
  }
  if (anyOld) {
    warnings.push(
      'At least one detected client is older than 4.1.70. The CLI requires v4.1.70+; ' +
        'ask the user to update before relying on it.',
    );
  }
  if (wsl) {
    warnings.push(
      'A Windows client was found from WSL. Prefer running the CLI from Windows (or Git Bash) ' +
        'so it can attach to the desktop editor.',
    );
  }

  return {
    ok,
    skill: SKILL_NAME,
    detectedAt: now(),
    os: osName,
    arch: normalizeArch(osArch),
    wsl,
    ambiguous,
    distribution: selected ? selected.distribution : '',
    edition: selected ? selected.edition : '',
    product: selected ? selected.product : '',
    command: selected ? selected.command : '',
    installDir: selected ? selected.installDir : '',
    executable: selected ? selected.executable : '',
    version: selected ? selected.version : '',
    buildId: selected ? selected.buildId : '',
    onPath: selected ? selected.onPath : false,
    selected,
    selectedReason,
    installations,
    warnings,
    minVersion: MIN_CLI_VERSION,
    recommendedVersion: RECOMMENDED_CLI_VERSION,
  };
}

module.exports = {
  SKILL_NAME,
  MIN_CLI_VERSION,
  RECOMMENDED_CLI_VERSION,
  DISTRIBUTIONS,
  classifyExe,
  classifyAppImage,
  editionOf,
  productOf,
  compareVersions,
  versionAtLeast,
  parseHelpOutput,
  probeExecutable,
  collectCandidates,
  detectInstallations,
  windowsKnownCandidates,
  macCandidates,
  linuxCandidates,
  isWsl,
  installDirOf,
};
