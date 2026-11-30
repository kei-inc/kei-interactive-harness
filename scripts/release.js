#!/usr/bin/env node
/**
 * Cut a release in one step: bump, tag, push.
 *
 *   npm run release <patch|minor|major>
 *
 * Refuses with uncommitted changes, because a release is exactly what is
 * committed. npm version bumps package.json, runs sync-version.js to move the
 * doc pins, commits "vX.Y.Z" and tags it; the push sends commit and tag
 * together, since projects install by tag.
 */
'use strict';
const path = require('path');
const { execSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const bump = process.argv[2];

if (!['patch', 'minor', 'major'].includes(bump)) {
  console.error('usage: npm run release <patch|minor|major>');
  console.error('  patch  fixes, wording, false positives');
  console.error('  minor  new checks, rules, rituals, metrics, agents');
  console.error('  major  anything that would break existing projects on sync');
  process.exit(2);
}

const dirty = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' }).trim();
if (dirty) {
  console.error('Uncommitted changes. Commit them first; the release is what is committed.');
  console.error(dirty);
  process.exit(1);
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status === null ? 1 : r.status);
};

run('npm', ['version', bump]);
run('git', ['push', '--follow-tags']);

const { version } = require(path.join(ROOT, 'package.json'));
console.log(`\nReleased v${version}. In each project:`);
console.log(`  npm i -D github:kei-inc/kei-interactive-harness#v${version} && npx harness sync`);
