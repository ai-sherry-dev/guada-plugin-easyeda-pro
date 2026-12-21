'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  compareVersions,
  versionAtLeast,
  parseHelpOutput,
  collectCandidates,
  detectInstallations,
  windowsKnownCandidates,
  classifyExe,
  classifyAppImage,
  installDirOf,
} = require('../lib/detect');

const HELP_123 = [
  'JLCEDA Pro 4.1.123.abcdef01',
  'Usage:',
  'lceda-pro <command> [options]',
  '',
  'Commands:',
  '  open      Open a project',
  '  invoke    Invoke a function',
  '',
].join('\n');

const HELP_120 = 'EasyEDA Pro 4.1.120.11111111\nUsage:\neasyeda-pro <command>\nCommands:\n  open\n';
const HELP_OLD = 'JLCEDA Pro 4.1.60\nUsage:\nlceda-pro <command>\nCommands:\n  open\n';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'easyeda-detect-')).replace(/\\/g, '/');
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'stub');
}

// 用 win32 布局做测试：临时目录盘符里的 ':' 不会像 linux PATH 那样被拆开
function winEnv(dir) {
  return {
    PATH: dir,
    ProgramFiles: `${dir}/__pf__`,
    LOCALAPPDATA: `${dir}/__lad__`,
    USERPROFILE: `${dir}/__up__`,
    HOME: '',
  };
}

function helpRunner(map) {
  return async (executable, args) => {
    if (args[0] !== '--help') {
      return { ok: false, exitCode: 1, timedOut: false, stdout: '', stderr: 'unexpected', json: null };
    }
    const stdout = typeof map === 'function' ? map(executable, args) : map[executable];
    if (!stdout) {
      return { ok: false, exitCode: 1, timedOut: false, stdout: '', stderr: 'boom', error: 'boom', json: null };
    }
    return { ok: true, exitCode: 0, timedOut: false, stdout, stderr: '', json: null };
  };
}

test('compareVersions / versionAtLeast', () => {
  assert.equal(compareVersions('4.1.123', '4.1.118'), 1);
  assert.equal(compareVersions('4.1.70', '4.1.70'), 0);
  assert.equal(compareVersions('4.1.69', '4.1.70'), -1);
  assert.equal(compareVersions('4.2.0', '4.1.200'), 1);
  assert.equal(compareVersions('4.1.123.abcdef01', '4.1.123'), 1);

  assert.equal(versionAtLeast('4.1.70', '4.1.70'), true);
  assert.equal(versionAtLeast('4.1.69', '4.1.70'), false);
  assert.equal(versionAtLeast('4.1.123.abcdef01', '4.1.70'), true);
  assert.equal(versionAtLeast('3.9.9', '4.1.70'), false);
  assert.equal(versionAtLeast('', '4.1.70'), false);
});

test('parseHelpOutput extracts header and version', () => {
  const parsed = parseHelpOutput(HELP_123);
  assert.equal(parsed.hasUsage, true);
  assert.equal(parsed.header, 'JLCEDA Pro 4.1.123.abcdef01');
  assert.equal(parsed.version, '4.1.123.abcdef01');

  const fallback = parseHelpOutput('Some Tool 2.3.4\nUsage:\n  foo\n');
  assert.equal(fallback.hasUsage, true);
  assert.equal(fallback.version, '2.3.4');

  const nonHelp = parseHelpOutput('error: something went wrong');
  assert.equal(nonHelp.hasUsage, false);
  assert.equal(nonHelp.version, '');
});

test('classify helpers', () => {
  assert.equal(classifyExe('C:\\Program Files\\lceda-pro\\lceda-pro.exe'), 'lceda-pro');
  assert.equal(classifyExe('/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro'), 'lceda-pro');
  assert.equal(classifyExe('/opt/EasyEDA-Pro'), 'easyeda-pro');
  assert.equal(classifyExe('lceda.exe'), '');
  assert.equal(classifyAppImage('lceda-pro-4.1.123-x86_64.AppImage'), 'lceda-pro');
  assert.equal(classifyAppImage('EasyEDA-Pro.AppImage'), 'easyeda-pro');
  assert.equal(classifyAppImage('lceda-pro-uninstall.AppImage'), '');
  assert.equal(installDirOf('C:\\Program Files\\lceda-pro\\lceda-pro.exe'), 'C:\\Program Files\\lceda-pro');
  assert.equal(
    installDirOf('/Applications/EasyEDA Pro.app/Contents/MacOS/easyeda-pro'),
    '/Applications/EasyEDA Pro.app',
  );
});

test('windowsKnownCandidates lists installer locations', () => {
  const list = windowsKnownCandidates({
    platform: 'win32',
    env: {
      ProgramFiles: 'C:\\Program Files',
      LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    },
  });
  const paths = list.map((x) => x.path);
  assert.ok(paths.includes('C:\\Program Files\\lceda-pro\\lceda-pro.exe'));
  assert.ok(paths.includes('C:\\Program Files\\JLCEDA Pro\\lceda-pro.exe'));
  assert.ok(paths.includes('C:\\Program Files\\EasyEDA Pro\\easyeda-pro.exe'));
  assert.ok(paths.includes('C:\\Users\\u\\AppData\\Local\\Programs\\lceda-pro\\lceda-pro.exe'));
  assert.ok(list.every((x) => x.source === 'known-dir' && x.distribution));
});

test('collectCandidates finds commands on PATH', () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const { candidates, warnings } = collectCandidates({
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
  });
  const hit = candidates.find((c) => c.distribution === 'lceda-pro');
  assert.ok(hit, 'expected lceda-pro candidate');
  assert.equal(hit.source, 'path');
  assert.equal(hit.path, `${dir}/lceda-pro.exe`);
  assert.deepEqual(warnings, []);
});

test('collectCandidates honors cliPath override and warns when missing', () => {
  const dir = tempDir();
  touch(`${dir}/custom/lceda-pro.exe`);
  const ok = collectCandidates({
    cliPath: `${dir}/custom/lceda-pro.exe`,
    platform: 'win32',
    env: winEnv(`${dir}/empty`),
    fsImpl: fs,
  });
  const configured = ok.candidates.find((c) => c.source === 'config');
  assert.ok(configured);
  assert.equal(configured.distribution, 'lceda-pro');

  const missing = collectCandidates({
    cliPath: `${dir}/nope/lceda-pro.exe`,
    platform: 'win32',
    env: winEnv(`${dir}/empty2`),
    fsImpl: fs,
  });
  assert.ok(missing.warnings.some((w) => /Configured cliPath was not found/.test(w)));
  assert.equal(missing.candidates.length, 0);
});

test('configured cliPath with a non-standard file name is still accepted', () => {
  const dir = tempDir();
  touch(`${dir}/custom/my-eda-clone.exe`);
  const { candidates } = collectCandidates({
    cliPath: `${dir}/custom/my-eda-clone.exe`,
    platform: 'win32',
    env: winEnv(`${dir}/empty3`),
    fsImpl: fs,
  });
  const configured = candidates.find((c) => c.source === 'config');
  assert.ok(configured);
  assert.equal(configured.path, `${dir}/custom/my-eda-clone.exe`);
  assert.equal(configured.distribution, '');
});

test('detectInstallations selects PATH install and probes version', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const res = await detectInstallations({
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl: helpRunner({ [`${dir}/lceda-pro.exe`]: HELP_123 }),
    now: () => '2026-12-21T00:00:00Z',
  });
  assert.equal(res.ok, true);
  assert.equal(res.distribution, 'lceda-pro');
  assert.equal(res.edition, 'mainland');
  assert.equal(res.product, 'JLCEDA Pro');
  assert.equal(res.version, '4.1.123.abcdef01');
  assert.equal(res.onPath, true);
  assert.equal(res.selectedReason, 'on PATH');
  assert.equal(res.ambiguous, false);
  assert.equal(res.installations.length, 1);
  assert.equal(res.installations[0].cliCapable, true);
  assert.equal(res.installations[0].probed, true);
  assert.deepEqual(res.warnings, []);
});

test('detectInstallations reports missing installation', async () => {
  const dir = tempDir();
  const res = await detectInstallations({
    platform: 'win32',
    env: winEnv(`${dir}/none`),
    fsImpl: fs,
    runCliImpl: helpRunner({}),
  });
  assert.equal(res.ok, false);
  assert.equal(res.selected, null);
  assert.equal(res.executable, '');
  assert.ok(res.warnings.some((w) => /No EasyEDA Pro CLI installation found/.test(w)));
});

test('detectInstallations flags ambiguous editions', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  touch(`${dir}/easyeda-pro.exe`);
  const res = await detectInstallations({
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl: helpRunner({
      [`${dir}/lceda-pro.exe`]: HELP_123,
      [`${dir}/easyeda-pro.exe`]: HELP_120,
    }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.ambiguous, true);
  assert.ok(res.warnings.some((w) => /Both lceda-pro/.test(w)));
  assert.equal(res.installations.length, 2);
});

test('configured cliPath wins over PATH and broken PATH entry is reported', async () => {
  const pathDir = tempDir();
  const cfgDir = tempDir();
  touch(`${pathDir}/lceda-pro.exe`);
  touch(`${cfgDir}/easyeda-pro.exe`);
  const res = await detectInstallations({
    cliPath: `${cfgDir}/easyeda-pro.exe`,
    platform: 'win32',
    env: winEnv(pathDir),
    fsImpl: fs,
    runCliImpl: helpRunner({
      [`${cfgDir}/easyeda-pro.exe`]: HELP_120,
    }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.executable, `${cfgDir}/easyeda-pro.exe`);
  assert.equal(res.distribution, 'easyeda-pro');
  assert.equal(res.selectedReason, 'configured cliPath');
  assert.equal(res.selected.cliCapable, true);
  const pathInst = res.installations.find((i) => i.onPath);
  assert.equal(pathInst.cliCapable, false);
  assert.equal(pathInst.probed, true);

  // 显式配置的候选探测失败时会回退到 PATH 上的可用项
  const fallback = await detectInstallations({
    cliPath: `${cfgDir}/easyeda-pro.exe`,
    platform: 'win32',
    env: winEnv(pathDir),
    fsImpl: fs,
    runCliImpl: helpRunner({
      [`${pathDir}/lceda-pro.exe`]: HELP_123,
    }),
  });
  assert.equal(fallback.executable, `${pathDir}/lceda-pro.exe`);
  assert.equal(fallback.selectedReason, 'on PATH');
});

test('old client version triggers warning', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const res = await detectInstallations({
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl: helpRunner({ [`${dir}/lceda-pro.exe`]: HELP_OLD }),
  });
  assert.equal(res.version, '4.1.60');
  assert.ok(res.warnings.some((w) => /older than 4\.1\.70/.test(w)));
});

test('probe:false leaves cliCapable null and probed false', async () => {
  const dir = tempDir();
  touch(`${dir}/lceda-pro.exe`);
  const res = await detectInstallations({
    probe: false,
    platform: 'win32',
    env: winEnv(dir),
    fsImpl: fs,
    runCliImpl: async () => {
      throw new Error('must not be called when probe=false');
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.installations[0].cliCapable, null);
  assert.equal(res.installations[0].probed, false);
  assert.equal(res.selectedReason, 'on PATH');
});
