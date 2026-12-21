'use strict';

/**
 * CLI 执行层：直接 child_process.execFile 起 lceda-pro / easyeda-pro（不走 shell）。
 *
 * 官方文档提醒 Windows PowerShell 无法捕获 CLI 的 stdout；Node 的 pipe 捕获
 * 没有这个问题，所以这里永远用 execFile 数组参数，不拼命令行。
 */

const { execFile } = require('node:child_process');

const DEFAULT_TIMEOUT_MS = 20000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

function tryParseJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * 执行 CLI。
 * @returns {Promise<{ok:boolean, exitCode:number, timedOut:boolean, stdout:string,
 *   stderr:string, error:string|undefined, json:any}>}
 */
function runCli(executable, args, options = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cwd,
    env,
    maxBuffer = MAX_BUFFER_BYTES,
  } = options;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    try {
      execFile(
        executable,
        Array.isArray(args) ? args : [],
        {
          timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
          maxBuffer,
          windowsHide: true,
          cwd: cwd || undefined,
          env: { ...process.env, ...(env || {}) },
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const out = String(stdout || '').replace(/\r/g, '');
          const err = String(stderr || '').replace(/\r/g, '').trim();
          finish({
            ok: !error,
            exitCode: error
              ? typeof error.code === 'number'
                ? error.code
                : -1
              : 0,
            timedOut: !!(error && error.killed),
            stdout: out,
            stderr: err,
            error: error ? String(error.message || error) : undefined,
            json: tryParseJson(out),
          });
        },
      );
    } catch (error) {
      finish({
        ok: false,
        exitCode: -1,
        timedOut: false,
        stdout: '',
        stderr: '',
        error: String((error && error.message) || error),
        json: null,
      });
    }
  });
}

/**
 * 把 CLI 的统一 JSON 信封拆成 { ok, value, error }。
 * 非 JSON 或缺少布尔 ok 字段时归为 NO_ENVELOPE 错误。
 */
function parseEnvelope(res) {
  const json = res && res.json;
  if (json && typeof json === 'object' && typeof json.ok === 'boolean') {
    return {
      ok: json.ok,
      value: json.value === undefined ? null : json.value,
      error: json.error || null,
      durationMs: json.durationMs,
    };
  }
  return {
    ok: false,
    value: null,
    error: {
      code: (res && res.timedOut) ? 'TIMEOUT' : 'NO_ENVELOPE',
      message:
        (res && (res.error || res.stderr || res.stdout)) ||
        `exit ${res ? res.exitCode : 'unknown'}`,
    },
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  runCli,
  parseEnvelope,
  tryParseJson,
};
