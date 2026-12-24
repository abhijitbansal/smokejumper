// Self-test of the clean-up rules: docs/uninstall.md as written passes, and each way of breaking the order or naming a wrong file fails.
// Run from site/:  node --test scripts/check-cleanup.selftest.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { slash } from '../src/content.ts';
import { checkCleanup } from './check-cleanup.mjs';
import { readUninstall } from './uninstall-doc.mjs';

const remove = readUninstall(readFileSync(new URL('../../docs/uninstall.md', import.meta.url), 'utf8'));
const names = slash.names;
const line = (text) => ({ text });
/** A copy of the real clean-up with one step's lines changed. */
function withLines(match, change) {
  return { ...remove, steps: remove.steps.map((s) => (match.test(s.label) ? { ...s, lines: change(s.lines) } : s)) };
}
const problemsOf = (r, page = '') => checkCleanup(r, names, page);

test('the clean-up of docs/uninstall.md passes, and all six steps are read', () => {
  assert.equal(remove.steps.length, 6);
  assert.deepEqual(problemsOf(remove), []);
});

test('a glob, a folder or a recursive remove of command files fails', () => {
  for (const bad of ['rm .claude/commands/smokejumper-*.md', 'rm -r .claude/commands', 'rm .claude/commands/*', 'rm .claude/commands/mine.md']) {
    const r = withLines(/slash commands/i, (ls) => [...ls, line(bad)]);
    assert.notDeepEqual(problemsOf(r), [], bad);
  }
});

test('a command file with no rm line of its own fails', () => {
  const r = withLines(/slash commands/i, (ls) => ls.filter((l) => !l.text.endsWith('smokejumper-compare.md')));
  assert.match(problemsOf(r).join('\n'), /smokejumper-compare\.md that skills install writes has no rm line/);
});

test('removing a command file before skills status or before git ls-files fails', () => {
  const steps = [...remove.steps];
  const at = steps.findIndex((s) => /slash commands/i.test(s.label));
  const check = steps.findIndex((s) => /what git and the disk hold/i.test(s.label));
  [steps[at], steps[check]] = [steps[check], steps[at]];
  const problems = problemsOf({ ...remove, steps }).join('\n');
  assert.match(problems, /comes before/);
});

test('skills status after the package is gone fails', () => {
  const steps = [...remove.steps];
  const pkg = steps.findIndex((s) => /skill and the package/i.test(s.label));
  const check = steps.findIndex((s) => /what git and the disk hold/i.test(s.label));
  [steps[pkg], steps[check]] = [steps[check], steps[pkg]];
  assert.match(problemsOf({ ...remove, steps }).join('\n'), /skills status/);
});

test('rm -rf and git checkout of .gitignore anywhere on the page fail', () => {
  assert.notDeepEqual(problemsOf(remove, 'rm -rf .claude'), []);
  assert.notDeepEqual(problemsOf(remove, 'git checkout -- .gitignore'), []);
});
