// The oracle of check-commands.mjs must refuse a flag that the docs give to another command.
// Run from site/:  node --test scripts/check-commands.selftest.mjs   (npm run check:commands runs it first)
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCliLine, readCliDocs } from './cli-docs.mjs';
import { checkBlock, checkExcerpt, readConfigSources } from './config-settings.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sources = readConfigSources(repoRoot);
const docs = readCliDocs(join(repoRoot, 'docs'));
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

const CRAWL = ['# crawl:', '#   # The most pages a crawl visits (1 to 1000).', '#   maxPages: 50', '#   # Example. The saved sign-in that every crawled page is requested with.', '#   # auth: user'];
const withLine = (at, line) => CRAWL.map((l, i) => (i === at ? line : l));

test('an excerpt of a commented block with its defaults passes', () => {
  assert.deepEqual(checkExcerpt(sources, CRAWL), []);
});

test('an excerpt with another default, an unknown key or a changed explanation fails', () => {
  assert.match(checkExcerpt(sources, withLine(2, '#   maxPages: 60')).join('\n'), /another default for crawl\.maxPages/);
  assert.match(checkExcerpt(sources, withLine(2, '#   maxPage: 50')).join('\n'), /no setting crawl\.maxPage\b/);
  assert.match(checkExcerpt(sources, withLine(4, '#   # login: user')).join('\n'), /no setting crawl\.login/);
  assert.match(checkExcerpt(sources, withLine(1, '#   # The most pages a crawl opens.')).join('\n'), /not found in/);
});

test('a block passes with nested settings, names of the reader and entries of a list', () => {
  const lines = [
    'auth:',
    '  user:',
    '    storageState: .auth/user.json',
    'http:',
    '  headers:',
    '    x-preview-key: ${PREVIEW_KEY}',
    'viewports:',
    '  - phone',
    '  - name: kiosk',
    '    width: 1080',
    'ignore:',
    '  - check: console',
    '    reason: Noise.',
  ];
  assert.deepEqual(checkBlock(sources, lines), []);
});

test('a block with a setting that the reference does not have fails', () => {
  for (const [lines, path] of [
    [['crawl:', '  maxpages: 50'], 'crawl.maxpages'],
    [['maxPages: 50'], 'maxPages'],
    [['auth:', '  user:', '    script: a.mts'], 'auth.user.script'],
    [['ignore:', '  - check: console', '    why: Noise.'], 'ignore.why'],
  ]) {
    assert.deepEqual(checkBlock(sources, lines), [`no setting ${path} in packages/spec/src/config-reference.ts`], path);
  }
});

test('a block that holds no setting, or a line that is no setting, fails', () => {
  assert.notDeepEqual(checkBlock(sources, ['# only a comment']), []);
  assert.notDeepEqual(checkBlock(sources, ['checks: { a11y: { gate: true } }']), []);
});

test('a command or a subcommand the docs do not have fails', () => {
  assert.notDeepEqual(problemsOf('npx smokejumper nosuch'), []);
  assert.notDeepEqual(problemsOf('npx smokejumper spec bogus'), []);
  assert.notDeepEqual(problemsOf('npx smokejumper auth bogus user'), []);
});
