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

  it('takes the model of the picture jobs from the table', () => {
    expect(pass()).toContain('on the model that the table under "Which model" in [SKILL.md](../SKILL.md) names for the level');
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

// D660: which model reads what stands in one table, so that no file can say something else, and nobody pays for a level unseen
describe('the table of models in SKILL.md', () => {
  const skill = read('SKILL.md');
  const levels = read('references/levels.md');
  const section = (): string => skill.slice(skill.indexOf('**Which model.**'));
  const row = (work: string): string[] => lineOf(skill, `| ${work}`).split('|').map((cell) => cell.trim()).slice(2, 4);

  it('is the only place that names a model for a job', () => {
    const files = ['SKILL.md', ...readdirSync(join(skillDir, 'references')).map((name) => `references/${name}`)];
    const naming = files.filter((file) => /(Opus|Haiku|Sonnet) \d/.test(read(file)));
    expect(naming).toEqual(['SKILL.md']);
  });

  it('gives the pictures to the strongest model at the thorough level and to the small one at the economy level', () => {
    expect(row('Picture jobs')).toEqual(['your strongest model that reads images', 'small model']);
    expect(row('Pages')[0]).toBe('your own model');
    expect(row('Joining')).toEqual(['your own model', 'your own model']);
    expect(section()).toContain('the strongest is Opus 5.6 (`claude-opus-5-6`) and the small one Haiku 5.5 (`claude-haiku-5-5`)');
  });

  it('has the user see the estimate and choose, also for a public site', () => {
    expect(section()).toContain('After the yes only, show the user the cost of each level and let them choose ([references/levels.md](references/levels.md))');
    expect(levels).toContain('Show the user those lines as printed: in tokens, never as money. Then ask: "Thorough, economy, or the code checks only?"');
    expect(levels).toContain('Ask also for a public site.');
    expect(levels).toContain('All of it comes after the yes to send pages, and never replaces it.');
  });

  it('allows no silent change of the model', () => {
    expect(levels).toContain('Never fall back in silence.');
    expect(levels).toContain('Never say that a model was switched unless the host shows it.');
    expect(levels).toContain('It is no answer to a sign-in page, a picture that is missing or a file the attach refused');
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
