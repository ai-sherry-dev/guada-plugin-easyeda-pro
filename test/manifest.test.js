'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_DIR = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'));

test('manifest.json matches GuaDa plugin contract', () => {
  assert.equal(manifest.id, 'easyeda-pro');
  assert.match(manifest.id, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.ok(manifest.name && manifest.name.length > 0);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.description && manifest.description.length > 0);
  assert.equal(manifest.main, 'index.js');
  assert.ok(fs.existsSync(path.join(PLUGIN_DIR, manifest.main)));
  assert.equal(manifest.apiVersion, 6);
  assert.ok(manifest.icon && fs.existsSync(path.join(PLUGIN_DIR, manifest.icon)));
  assert.ok(Array.isArray(manifest.permissions));

  assert.ok(manifest.configSchema && Array.isArray(manifest.configSchema.fields));
  const keys = manifest.configSchema.fields.map((f) => f.key);
  assert.ok(keys.includes('cliPath'));
  for (const field of manifest.configSchema.fields) {
    assert.ok(field.key && field.label && field.type);
  }
});

test('attribution and license files exist', () => {
  assert.ok(fs.existsSync(path.join(PLUGIN_DIR, 'LICENSE')));
  const notice = fs.readFileSync(path.join(PLUGIN_DIR, 'NOTICE'), 'utf8');
  assert.match(notice, /easyeda\/easyeda-cli-skill/);
  assert.match(notice, /Apache-2\.0/);
  assert.match(notice, /0bbcd31e0903db6b4ca2db35129d8a68fea27bb0/);
  const skillLicense = fs.readFileSync(
    path.join(PLUGIN_DIR, 'skills', 'easyeda-cli', 'LICENSE'),
    'utf8',
  );
  assert.match(skillLicense, /Apache License/);
});

test('bundled upstream SKILL.md keeps its expected frontmatter', () => {
  const raw = fs.readFileSync(
    path.join(PLUGIN_DIR, 'skills', 'easyeda-cli', 'SKILL.md'),
    'utf8',
  );
  assert.match(raw, /^---\r?\nname: easyeda-cli\r?\n/);
  assert.match(raw, /description: >-/);
});
