import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSkill, qa, root } from './skill-shared';

/** What 0.4.0 added that an agent has to find from the user's own words: comparing runs, and the report's Run setup. */
const analyze = readFileSync(join(root, 'skills', 'smokejumper', 'references', 'analyze.md'), 'utf8');
const section = analyze.split('\n## Compare runs\n')[1]?.split('\n## ')[0] ?? '';
const skill = loadSkill();
const QUESTIONS = ['what changed since the last run', 'did my fix work', 'is it slower than last week'];

describe('the route to comparing runs', () => {
  it.each(QUESTIONS)('the description carries the question "%s"', (question) => {
    expect(String(skill.frontmatter.description)).toContain(question);
  });

  it('"What to do" sends those questions to analyze.md', () => {
    const table = skill.body.split('\n## What to do\n')[1]?.split('\n## ')[0] ?? '';
    const row = table.split('\n').find((line) => line.startsWith('|') && line.includes('what changed since the last run')) ?? '';
    for (const words of ['a fix worked', 'got slower since the last run', 'slower than last week']) expect(row, words).toContain(words);
    expect(row).toContain('(references/analyze.md)');
  });
});

describe('references/analyze.md: how to compare runs', () => {
  it('says which run is compared with which when none is named', () => {
    expect(section).toMatch(/without `--with`[^\n]*same group[^\n]*else[^\n]*same command and base URL/i);
    expect(section).toMatch(/older of the two is always "then"/);
  });

  // a `run --spec` re-check is a run of the same command and address, so it becomes the default "then" of the next comparison
  it('warns that a one-spec re-check can be the default pick, and to name the runs', () => {
    expect(section).toMatch(/`run --spec`[^\n]*default/);
  });

  it('says how to pick another run: list them, then name one with --with', () => {
    const list = section.indexOf('npx --no-install smokejumper runs --json');
    const pick = section.indexOf('npx --no-install smokejumper compare [run] --with <run>');
    expect([list, pick].every((at) => at >= 0), `positions ${[list, pick]}`).toBe(true);
  });

  it('answers "slower than last week" with history, its route view and a comparison with the run of that week', () => {
    expect(section).toContain('npx --no-install smokejumper history --route <route>');
    expect(section).toMatch(/last week/);
    expect(section).toMatch(/no run from then[^\n]*say so/i);
  });

  it.each([
    ['fixed', 'looked for it again'],
    ['new', 'the earlier run looked there and did not'],
    ['fails the run now, and did not then', 'it gates now and did not before'],
    ['not checked in this run', 'this run did not look'],
    ['not compared', 'cannot be told apart'],
    ['not seen before', 'the earlier run did not look'],
  ])('says what "%s" means', (word, meaning) => {
    const row = section.split('\n').find((line) => line.startsWith(`| \`${word}\``)) ?? '';
    expect(row, word).toContain(meaning);
  });

  it('never has "not checked" or "not compared" reported as fixed', () => {
    expect(section).toContain('Never report a problem that is "not checked in this run" or "not compared" as fixed.');
  });
});

describe('references/qa-change.md: the fixes are proved by a comparison', () => {
  const step6 = /^6\. .*(?:\n {2,}.*)*/m.exec(qa())?.[0] ?? '';
  const proof = step6.split('\n').find((line) => line.includes('**Prove the fixes.**')) ?? '';

  it('compares the last full run with the first full run, both named, so a one-spec re-check is not the "then" run', () => {
    expect(proof).toContain("npx --no-install smokejumper compare '<last full run directory>' --with '<first full run directory>'");
  });

  it('counts a finding as fixed only when the comparison lists it as fixed', () => {
    expect(proof).toMatch(/only[^.]*`fixed`/);
    expect(proof).toMatch(/`not checked in this run`[^.]*not fixed/);
  });

  it('keeps the run directory of the first full run', () => {
    const step5 = /^5\. .*(?:\n {2,}.*)*/m.exec(qa())?.[0] ?? '';
    expect(step5).toMatch(/keep[^.]*first full run/i);
  });
});

describe('what 0.4.0 changed for init, the config and the report', () => {
  it('says init writes every setting commented out, and prints it with --print-config', () => {
    const step0 = qa().split('\n').find((line) => line.startsWith('0. ')) ?? '';
    expect(step0).toMatch(/every setting at its default, commented out/);
    expect(step0).toContain('smokejumper init --print-config');
  });

  it('says a command in a folder below the project finds the config', () => {
    expect(skill.body).toMatch(/folder or one below it[^\n]*`config: <path>`/);
  });

  it('has the agent tell the user what a report names before they share it', () => {
    const rules = skill.body.split('\n## Rules\n')[1] ?? '';
    const rule = rules.split('\n').find((line) => line.includes('How this run was set up')) ?? '';
    expect(rule).toMatch(/before the user shares a report/i);
    expect(rule).toContain('uncommitted files');
    expect(rule).toContain('environment variable');
  });

  it('names the one file to send, and keeps the traces back because they hold the session', () => {
    const rules = skill.body.split('\n## Rules\n')[1] ?? '';
    const rule = rules.split('\n').find((line) => line.includes('Which file to send')) ?? '';
    expect(rule).toContain('shareable copy');
    expect(rule).toContain('holds its pictures and logs');
    expect(rule).toMatch(/look through it first/);
    expect(rule).toMatch(/never [^.]*`traces\/`/i);
    expect(rule).toMatch(/session cookie/);
  });
});
