#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const base = process.argv[2];
if (!base) {
  console.error('Usage: node scripts/validate-migration-order.js <base-commit>');
  process.exit(2);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
const baseFiles = git('ls-tree', '-r', '--name-only', base, '--', 'migrations/');
const changes = git('diff', '--find-renames', '--name-status', base, 'HEAD', '--', 'migrations/').map((line) => line.split('\t'));
const added = changes.flatMap(([status, first, second]) => status === 'A' || status.startsWith('C') ? [first] : status.startsWith('R') ? [second] : []);
const deleted = changes.flatMap(([status, first]) => status === 'D' || status.startsWith('R') ? [first] : []);
const invalid = [];
const parse = (file) => {
  const name = file.split('/').pop();
  const match = name.match(/^(\d+)_([a-z0-9][a-z0-9_-]*)\.js$/);
  return match ? { file, version: Number(match[1]) } : null;
};

for (const file of deleted) {
  console.error(`Migration deletion is not allowed in a pull request: ${file}`);
  invalid.push(file);
}
const parsedBase = baseFiles.map(parse).filter(Boolean);
const maxBase = parsedBase.reduce((max, item) => item.version > max.version ? item : max, { version: 0, file: '(no existing migration)' });
const seenAdded = new Map();
for (const file of added) {
  const item = parse(file);
  if (!item) {
    console.error(`Invalid migration filename ${file}; expected <number>_<lowercase_description>.js`);
    invalid.push(file);
    continue;
  }
  const prior = seenAdded.get(item.version);
  if (prior) {
    console.error(`Duplicate migration version ${item.version}: ${prior} and ${file}`);
    invalid.push(file);
    continue;
  }
  seenAdded.set(item.version, file);
  if (item.version <= maxBase.version) {
    const collision = parsedBase.find((candidate) => candidate.version === item.version) ?? maxBase;
    console.error(`Migration ${file} has version ${item.version}, which must be greater than ${maxBase.version}; conflicting/base file: ${collision.file} (max version ${maxBase.file})`);
    invalid.push(file);
  }
}
if (invalid.length) process.exit(1);
console.log(added.length ? `Validated ${added.length} added migration file(s).` : 'No migration files added; database startup was not required.');
