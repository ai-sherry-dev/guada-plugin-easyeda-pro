'use strict';

/**
 * easyeda_status 工具的状态聚合：探测 CLI + 调 doctor / mode query / session list，
 * 产出一个紧凑的 JSON 对象（几 KB），并给出下一步提示。
 */

const {
  detectInstallations,
  MIN_CLI_VERSION,
  RECOMMENDED_CLI_VERSION,
  versionAtLeast,
} = require('./detect');
const { runCli, parseEnvelope } = require('./cli');

function summarizeDoctor(res) {
  const env = parseEnvelope(res);
  if (!env.ok || !env.value || typeof env.value !== 'object') {
    return { ok: false, connected: false, error: env.error || null };
  }
  const v = env.value;
  return {
    ok: true,
    connected: v.connected === true,
    endpoint: v.endpoint === undefined ? null : v.endpoint,
    bridgeVersion: v.bridgeVersion === undefined ? null : v.bridgeVersion,
    versionMatch: v.versionMatch === undefined ? null : v.versionMatch,
    resultChannel: v.resultChannel === undefined ? null : v.resultChannel,
  };
}

function summarizeMode(res) {
  const env = parseEnvelope(res);
  if (!env.ok || !env.value || typeof env.value !== 'object') {
    return { ok: false, mode: null, error: env.error || null };
  }
  return { ok: true, mode: env.value.mode === undefined ? null : env.value.mode };
}

function summarizeSessions(res) {
  const env = parseEnvelope(res);
  if (!env.ok || !Array.isArray(env.value)) {
    return { ok: false, count: 0, sessions: [], error: env.error || null };
  }
  const sessions = env.value.slice(0, 50).map((s) => ({
    sessionId: (s && s.sessionId) || null,
    origin: (s && s.origin) || null,
    path: (s && s.path) || null,
    title: (s && s.title) || null,
  }));
  return { ok: true, count: env.value.length, sessions };
}

function compactInstallation(inst) {
  const out = {
    distribution: inst.distribution,
    executable: inst.executable,
    installDir: inst.installDir,
    version: inst.version || '',
    onPath: inst.onPath === true,
    cliCapable: inst.cliCapable === undefined ? null : inst.cliCapable,
    probed: inst.probed === true,
    source: inst.source,
  };
  if (inst.probeError) out.probeError = inst.probeError;
  return out;
}

function buildNextSteps(status) {
  const steps = [];
  if (!status.ok) {
    steps.push(
      `未找到嘉立创EDA专业版桌面客户端内置 CLI（lceda-pro / easyeda-pro）。请安装桌面客户端（最低 V${MIN_CLI_VERSION}，推荐 V${RECOMMENDED_CLI_VERSION}+）：国内版 https://lceda.cn/page/download，国际版 https://easyeda.com/page/download。浏览器/在线版不支持 CLI。`,
    );
    steps.push(
      '如果已安装但未被探测到：在插件设置里填写 cliPath（可执行文件绝对路径），或把安装目录加入 PATH 后重启宿主再试。',
    );
    return steps;
  }
  if (status.warnings && status.warnings.some((w) => /^Configured cliPath was not found/.test(String(w)))) {
    steps.push('插件设置里的 cliPath 指向的文件不存在：请检查路径，或清空 cliPath 让插件自动探测。');
  }
  if (status.cliCapable === false) {
    steps.push(
      'CLI 可执行文件存在但 --help 探测失败：确认客户端版本 ≥ V4.1.70，或修复/重装客户端；也可在插件设置里用 cliPath 指定正确路径。',
    );
  }
  if (status.versionGate.meetsMinimum === false) {
    steps.push(
      `当前客户端版本 ${status.version} 低于 CLI 最低要求 ${status.versionGate.minimum}，请先升级桌面客户端（推荐 ≥ ${status.versionGate.recommended}）。`,
    );
  }
  if (status.ambiguous) {
    steps.push('同时检测到国内版（lceda-pro）与国际版（easyeda-pro）：询问用户要驱动哪一个，不要混用两个版本的会话。');
  }
  if (!status.onPath) {
    steps.push(
      `CLI 不在 PATH 中：调用时使用绝对路径 ${status.executable}；插件启用时已尝试把该目录加入宿主 shell 的 PATH。`,
    );
  }
  if (status.bridge) {
    const doctor = status.bridge.doctor;
    if (!doctor.ok || !doctor.connected) {
      steps.push(
        '桌面客户端桥接未连接：请用户打开嘉立创EDA专业版桌面客户端（并打开一个工程窗口），确认客户端在运行后重新调用 easyeda_status。',
      );
    } else {
      const mode = status.bridge.mode && status.bridge.mode.mode ? status.bridge.mode.mode : 'unknown';
      steps.push(
        `环境就绪：按 easyeda-cli 技能用 run_command 调用 CLI（open → doc api → invoke → 保存/导出 → session close --session <id> --destroy）；当前运行模式 ${mode}。`,
      );
    }
  }
  return steps;
}

async function buildStatus(options = {}) {
  const {
    config = {},
    timeoutMs = 15000,
    bridgeTimeoutMs = 8000,
    runCliImpl = runCli,
    ...detectOptions
  } = options;

  const detected = await detectInstallations({
    cliPath: (config && config.cliPath) || '',
    probe: true,
    probeTimeoutMs: timeoutMs,
    runCliImpl,
    ...detectOptions,
  });

  const selected = detected.selected;
  const status = {
    ok: detected.ok,
    skill: 'easyeda-cli',
    detectedAt: detected.detectedAt,
    platform: `${detected.os}/${detected.arch}`,
    distribution: detected.distribution,
    edition: detected.edition,
    product: detected.product,
    executable: detected.executable,
    installDir: detected.installDir,
    version: detected.version,
    onPath: detected.onPath,
    ambiguous: detected.ambiguous,
    selectedReason: detected.selectedReason,
    cliCapable: selected ? selected.cliCapable : null,
    versionGate: {
      minimum: MIN_CLI_VERSION,
      recommended: RECOMMENDED_CLI_VERSION,
      meetsMinimum: detected.version ? versionAtLeast(detected.version, MIN_CLI_VERSION) : null,
      recommendedMet: detected.version
        ? versionAtLeast(detected.version, RECOMMENDED_CLI_VERSION)
        : null,
    },
    installations: (detected.installations || []).map(compactInstallation),
    warnings: detected.warnings || [],
    bridge: null,
    notes: [],
    next: [],
  };

  if (detected.ok && detected.executable) {
    // 串行调用：同一个本地桥接同时收到多个 CLI 请求没有收益，串行更稳
    const doctorRaw = await runCliImpl(detected.executable, ['doctor'], {
      timeoutMs: bridgeTimeoutMs,
    });
    const modeRaw = await runCliImpl(detected.executable, ['mode', 'query'], {
      timeoutMs: bridgeTimeoutMs,
    });
    const sessionsRaw = await runCliImpl(detected.executable, ['session', 'list'], {
      timeoutMs: bridgeTimeoutMs,
    });
    status.bridge = {
      doctor: summarizeDoctor(doctorRaw),
      mode: summarizeMode(modeRaw),
      sessions: summarizeSessions(sessionsRaw),
    };
  }

  if (detected.os === 'windows') {
    status.notes.push(
      'Windows PowerShell 可能捕获不到 lceda-pro 的 stdout；在 run_command 里请用 Git Bash，或用 | Out-String / Start-Process -Wait -RedirectStandardOutput。',
    );
  }
  status.next = buildNextSteps(status);
  return status;
}

module.exports = {
  summarizeDoctor,
  summarizeMode,
  summarizeSessions,
  compactInstallation,
  buildNextSteps,
  buildStatus,
};
