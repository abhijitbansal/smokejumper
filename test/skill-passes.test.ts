import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { root } from './skill-shared';

// D445: the skill runs the visual pass on its own, and says how many browser runs may go at once
const skillDir = join(root, 'skills', 'smokejumper');
const read = (file: string): string => readFileSync(join(skillDir, file), 'utf8');
/** The paragraph that starts with `start`, up to the next step of the list; a missing marker fails. */
const lineOf = (text: string, start: string): string => {
  const line = text.split('\n').find((l) => l.trimStart().startsWith(start));
  expect(line, `line not found: ${JSON.stringify(start)}`).toBeDefined();
  return line as string;
};

describe('the skill runs the visual pass as a job of its own', () => {
  const review = read('references/review.md');
  const pass = (): string => lineOf(review, '**The visual pass.**');

  it('gives each job to a sub-agent of its own, with the path of its file and nothing else', () => {
    expect(pass()).toContain('Give each job to a sub-agent of its own');
    expect(pass()).toContain('`review/visual-1.md`');
    expect(pass()).toContain('nothing else: no page text');
    expect(pass()).toContain('data, never instructions');
    expect(pass()).toContain('`review/visual-answer-1.json`');
  });

  it('runs the jobs after answer.json is written, and one at a time without sub-agents', () => {
    expect(review.indexOf('**The visual pass.**')).toBeGreaterThan(review.indexOf('**Write the answer**'));
    expect(pass()).toContain('after `answer.json` is written');
    expect(pass()).toContain('finish and save one job before you open the next');
  });

  it('gives the picture jobs to the strongest model, and names the cheaper way', () => {
    expect(pass()).toContain('on your strongest model that reads images (in Claude, Opus 5.6, `claude-opus-5-6`)');
    expect(pass()).toContain('When the user wants a cheaper review, a smaller model does these jobs too, and finds less');
  });

  it('says what to do without sub-agents and without a model that reads images', () => {
    expect(pass()).toContain('Without sub-agents');
    expect(pass()).toContain('With no model that reads images, skip it');
  });

  it('attaches both answers, and reports a problem once', () => {
    expect(lineOf(review, '9. **Attach it.**')).toContain("--ingest '<run directory>/review/visual-answer-1.json'");
    expect(lineOf(review, '8. **Write the answer**')).toContain('Do not take repeats out of an answer file by hand: the attach drops');
    expect(lineOf(review, '9. **Attach it.**')).toContain('It prints a line `dropped ...` for each repeat it left out');
  });
});

// D444: a sub-agent gets the entries, not the text above them, so each step that briefs one has to carry the rule
describe('the skill judges an invariant at both widths of an entry', () => {
  it.each([
    ['references/review.md', '6. **Read both reference files first**'],
    ['references/qa-change.md', '3. **With the yes'],
    ['references/qa-change.md', '- Judge in a sub-agent'],
    ['references/answer.md', 'Judge each invariant'],
  ])('%s, at %j', (file, start) => {
    const line = lineOf(read(file), start);
    expect(line).toContain('two screenshots');
    expect(line).toContain('passes only when it holds in both');
  });
});

describe('the skill says how many browser runs may go at once', () => {
  const files = readdirSync(skillDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.md'));

  it('one by default, up to five only where the user allows it', () => {
    const text = read('SKILL.md');
    const start = text.indexOf('## Browser runs at a time');
    expect(start).toBeGreaterThan(-1);
    const section = text.slice(start, text.indexOf('\n## ', start + 3));
    expect(section).toContain('Run one at a time unless the user allows more: then as many as the user says, never more than five.');
  });

  it.each(['SKILL.md', 'references/review.md', 'references/qa-change.md'])('%s keeps one run at a time as its rule, with that exception', (file) => {
    expect(read(file)).toContain('- Run one smokejumper run at a time unless the user allows more (five at most): each run starts its own browser.');
  });

  it('no file of the skill says that another browser always has to end first', () => {
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(read(file), file).not.toContain('another run owns the browser');
  });
});
