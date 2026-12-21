// The oracle of check-commands.mjs must refuse a flag that the docs give to another command.
// Run from site/:  node --test scripts/check-commands.selftest.mjs   (npm run check:commands runs it first)
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCliLine, readCliDocs } from './cli-docs.mjs';

const docs = readCliDocs(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs'));
const problemsOf = (line) => checkCliLine(docs, line, line.replace(/^npx smokejumper\s+/, ''));

test('a flag the docs give to that command passes', () => {
  for (const line of [
    'npx smokejumper crawl http://localhost:3000 --dev-server',
    'npx smokejumper init --print-config',
    'npx smokejumper run --changed --base origin/main',
    'npx smokejumper auth from-chrome user --default-port',
    'npx smokejumper spec proposals',
    'npx smokejumper compare --with 2026-12-21',
    'npx smokejumper skills install',
    'npx smokejumper report',
  ]) {
    assert.deepEqual(problemsOf(line), [], line);
  }
});

test('a global flag passes on any command', () => {
  assert.deepEqual(problemsOf('npx smokejumper crawl http://localhost:3000 --quiet'), []);
  assert.deepEqual(problemsOf('npx smokejumper init --cwd apps/web'), []);
});

test('a flag that the docs give to another command fails (it passed in 0.3: the text was somewhere in the docs)', () => {
  for (const line of [
    'npx smokejumper init --dev-server',
    'npx smokejumper report --max-pages 20',
    'npx smokejumper compare --route /checkout',
    'npx smokejumper auth login user --default-port',
  ]) {
    assert.notDeepEqual(problemsOf(line), [], line);
  }
});

test('a command or a subcommand the docs do not have fails', () => {
  assert.notDeepEqual(problemsOf('npx smokejumper nosuch'), []);
  assert.notDeepEqual(problemsOf('npx smokejumper spec bogus'), []);
  assert.notDeepEqual(problemsOf('npx smokejumper auth bogus user'), []);
});
