'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EasyEdaProPlugin = require('../index');
const { GUADA_PREFACE, parseFrontmatter, buildSkillDef } = require('../lib/skill');

const PLUGIN_DIR = path.resolve(__dirname, '..');
const SKILL_DIR = path.join(PLUGIN_DIR, 'skills', 'easyeda-cli');

function fakeCtx(dataDir) {
  const captured = { skills: [], tools: [] };
  const ctx = {
    plugin: { id: 'easyeda-pro', dir: PLUGIN_DIR, dataDir },
    config: { getData: async () => ({}) },
    skills: {
      register: (def) => {
        captured.skills.push(def);
        return () => {};
      },
    },
    tools: {
      register: (def) => {
        captured.tools.push(def);
        return () => {};
      },
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  return { ctx, captured };
}

test('parseFrontmatter handles folded description blocks', () => {
  const sample = [
    '---',
    'name: easyeda-cli',
    'description: >-',
    '  Drive EasyEDA Pro through its built-in CLI.',
    '  Trigger on: "easyeda-pro", "lceda-pro".',
    'license: Apache-2.0',
    '---',
    '',
    '# Body',
    'hello',
  ].join('\n');
  const { data, body } = parseFrontmatter(sample);
  assert.equal(data.name, 'easyeda-cli');
  assert.equal(
    data.description,
    'Drive EasyEDA Pro through its built-in CLI. Trigger on: "easyeda-pro", "lceda-pro".',
  );
  assert.equal(data.license, 'Apache-2.0');
  assert.ok(body.startsWith('# Body'));
});

test('buildSkillDef builds a registrable skill from bundled upstream files', () => {
  const def = buildSkillDef({
    skillDir: SKILL_DIR,
    version: '0.1.0',
    author: 'test',
  });
  assert.equal(def.name, 'easyeda-cli');
  assert.ok(def.description.length > 100);
  assert.match(def.description, /EasyEDA Pro/);
  assert.ok(def.content.startsWith(GUADA_PREFACE));
  assert.match(def.content, /# EasyEDA Pro CLI/);
  assert.match(def.content, /easyeda_status/);
  // 宿主 skill_learn 的 60k 字符上限
  assert.ok(def.content.length < 60000, `skill content too long: ${def.content.length}`);
  assert.equal(def.resourceBase.kind, 'directory');
  assert.equal(def.resourceBase.path, SKILL_DIR);
  for (const rel of [
    'SKILL.md',
    'LICENSE',
    'scripts/detect-easyeda-cli.sh',
    'scripts/detect-easyeda-cli.ps1',
    'scripts/detect-easyeda-cli.cmd',
  ]) {
    assert.ok(fs.existsSync(path.join(SKILL_DIR, rel)), `missing ${rel}`);
  }
});

test('apply registers exactly one skill and one read-only tool', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyeda-pro-plugin-'));
  const { ctx, captured } = fakeCtx(dataDir);
  const plugin = new EasyEdaProPlugin();
  await plugin.apply(ctx);

  assert.equal(captured.skills.length, 1);
  assert.equal(captured.skills[0].name, 'easyeda-cli');

  assert.equal(captured.tools.length, 1);
  const tool = captured.tools[0];
  assert.equal(tool.name, 'easyeda_status');
  assert.equal(tool.readOnly, true);
  assert.equal(tool.dangerLevel, 'safe');
  assert.ok(tool.parameters && tool.parameters.timeout_ms);
  assert.equal(tool.parameters.timeout_ms.required, false);
  assert.equal(typeof tool.execute, 'function');

  const pluginManifest = plugin.manifest;
  assert.equal(pluginManifest.id, 'easyeda-pro');
  assert.equal(pluginManifest.apiVersion, 6);
});

test('easyeda_status tool returns a JSON status document', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyeda-pro-plugin-'));
  const { ctx, captured } = fakeCtx(dataDir);
  const plugin = new EasyEdaProPlugin();
  await plugin.apply(ctx);
  plugin.ctx = ctx;

  const output = await captured.tools[0].execute({});
  const status = JSON.parse(output);
  assert.equal(status.skill, 'easyeda-cli');
  assert.equal(typeof status.ok, 'boolean');
  assert.equal(status.versionGate.minimum, '4.1.70');
  assert.ok(Array.isArray(status.next));
});

test('injectCliPath / restoreCliPath update PATH idempotently', () => {
  const original = process.env.PATH;
  const plugin = new EasyEdaProPlugin();
  try {
    process.env.PATH = '/usr/bin:/bin';
    const dir = path.resolve('/opt/easyeda-cli-bin');
    plugin.injectCliPath(dir);
    assert.equal(process.env.PATH, `${dir}${path.delimiter}/usr/bin:/bin`);
    plugin.injectCliPath(dir);
    assert.equal(process.env.PATH.split(path.delimiter).filter((p) => p === dir).length, 1);
    plugin.restoreCliPath();
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  } finally {
    process.env.PATH = original;
  }
});

test('restoreCliPath does not clobber later external PATH changes', () => {
  const original = process.env.PATH;
  const plugin = new EasyEdaProPlugin();
  try {
    process.env.PATH = '/usr/bin';
    plugin.injectCliPath(path.resolve('/opt/easyeda-cli-bin'));
    process.env.PATH = '/changed/by/someone-else';
    plugin.restoreCliPath();
    assert.equal(process.env.PATH, '/changed/by/someone-else');
  } finally {
    process.env.PATH = original;
  }
});

test('onStart / onStop run without throwing on a machine without Pro CLI', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyeda-pro-plugin-'));
  const { ctx } = fakeCtx(dataDir);
  const plugin = new EasyEdaProPlugin();
  await plugin.apply(ctx);
  await plugin.onStart(ctx);
  await plugin.onStop();
});
