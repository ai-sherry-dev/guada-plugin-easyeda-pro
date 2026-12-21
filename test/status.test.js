'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildStatus, summarizeDoctor, summarizeMode, summarizeSessions } = require('../lib/status');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'easyeda-status-')).replace(/\\/g, '/');
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'stub');
}

function winEnv(dir) {
  return {
    PATH: dir,
    ProgramFiles: `${dir}/__pf__`,
    LOCALAPPDATA: `${dir}/__lad__`,
    USERPROFILE: `${dir}/__up__`,
    HOME: '',
  };
}

function envelope(payload) {
  return {
    ok: true,
    exitCode: 0,
    timedOut: false,
    stdout: JSON.stringify(payload),
    stderr: '',
    json: payload,
  };
}

function makeRunner({ help, doctor, mode, sessions }) {
  return async (executable, args) => {
    if (args[0] === '--help') {
      return {
        ok: true,
        exitCode: 0,
        timedOut: false,
        stdout: help,
        stderr: '',
        json: null,
      };
    }
    if (args[0] === 'doctor') return envelope(doctor);
    if (args[0] === 'mode') return envelope(mode);
    if (args[0] === 'session') return envelope(sessions);
    return { ok: false, exitCode: 1, timedOut: false, stdout: '', stderr: 'unexpected', json: null };
  };
}

const HELP_READY = 'JLCEDA Pro 4.1.123.abcdef01\nUsage:\nlceda-pro <command>\nCommands:\n  open\n';

test('buildStatus reports ready environment', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const runCliImpl = makeRunner({
    help: HELP_READY,
    doctor: {
      ok: true,
      value: {
        endpoint: 'JLCEDAProf126dbc1',
        connected: true,
        bridgeVersion: '4.1.123',
        versionMatch: true,
        resultChannel: 'ws',
      },
    },
    mode: { ok: true, value: { mode: 'HALF_OFFLINE' } },
    sessions: {
      ok: true,
      value: [
        { sessionId: 's1', origin: 'user', path: 'D:/work/Board.eprj3', title: 'Board | JLCEDA' },
      ],
    },
  });

  const status = await buildStatus({
    config: {},
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl,
  });

  assert.equal(status.ok, true);
  assert.equal(status.skill, 'easyeda-cli');
  assert.equal(status.distribution, 'lceda-pro');
  assert.equal(status.version, '4.1.123.abcdef01');
  assert.equal(status.versionGate.minimum, '4.1.70');
  assert.equal(status.versionGate.meetsMinimum, true);
  assert.equal(status.versionGate.recommendedMet, true);
  assert.equal(status.bridge.doctor.connected, true);
  assert.equal(status.bridge.doctor.endpoint, 'JLCEDAProf126dbc1');
  assert.equal(status.bridge.mode.mode, 'HALF_OFFLINE');
  assert.equal(status.bridge.sessions.count, 1);
  assert.equal(status.bridge.sessions.sessions[0].sessionId, 's1');
  assert.ok(status.next.some((s) => /环境就绪/.test(s)));
});

test('buildStatus reports missing installation with guidance', async () => {
  const dir = tempDir();
  const status = await buildStatus({
    config: {},
    platform: 'win32',
    env: winEnv(`${dir}/none`),
    fsImpl: fs,
    runCliImpl: makeRunner({ help: '', doctor: {}, mode: {}, sessions: {} }),
  });
  assert.equal(status.ok, false);
  assert.equal(status.bridge, null);
  assert.ok(status.warnings.some((w) => /No EasyEDA Pro CLI installation found/.test(w)));
  assert.ok(status.next.some((s) => /未找到嘉立创EDA专业版桌面客户端内置 CLI/.test(s)));
});

test('buildStatus reports disconnected bridge and legacy version', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const helpOld = 'JLCEDA Pro 4.1.60\nUsage:\nlceda-pro <command>\nCommands:\n  open\n';
  const runCliImpl = makeRunner({
    help: helpOld,
    doctor: { ok: true, value: { endpoint: 'E', connected: false, bridgeVersion: null, versionMatch: null } },
    mode: { ok: true, value: { mode: 'OFFLINE' } },
    sessions: { ok: true, value: [] },
  });

  const status = await buildStatus({
    config: {},
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl,
  });

  assert.equal(status.ok, true);
  assert.equal(status.version, '4.1.60');
  assert.equal(status.versionGate.meetsMinimum, false);
  assert.equal(status.bridge.doctor.connected, false);
  assert.ok(status.next.some((s) => /低于 CLI 最低要求/.test(s)));
  assert.ok(status.next.some((s) => /桥接未连接/.test(s)));
  assert.ok(status.warnings.some((w) => /older than 4\.1\.70/.test(w)));
});

test('buildStatus surfaces missing configured cliPath', async () => {
  const dir = tempDir();
  const status = await buildStatus({
    config: { cliPath: `${dir}/missing/lceda-pro.exe` },
    platform: 'win32',
    env: winEnv(`${dir}/none`),
    fsImpl: fs,
    runCliImpl: makeRunner({ help: '', doctor: {}, mode: {}, sessions: {} }),
  });
  assert.equal(status.ok, false);
  assert.ok(status.warnings.some((w) => /Configured cliPath was not found/.test(w)));
  assert.ok(status.next.some((s) => /cliPath/.test(s)));
});

test('summarizers tolerate malformed envelopes', () => {
  assert.deepEqual(
    summarizeDoctor({ ok: false, exitCode: 1, timedOut: false, stdout: '', stderr: 'x', json: null }),
    { ok: false, connected: false, error: { code: 'NO_ENVELOPE', message: 'x' } },
  );
  assert.equal(summarizeMode({ json: null, stdout: '', ok: false, exitCode: 1 }).ok, false);
  const bad = summarizeSessions({ json: null, stdout: 'nope', ok: true, exitCode: 0 });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.sessions, []);
});
