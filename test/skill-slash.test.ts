import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';
import { root } from './helpers/cli-docs';

/**
 * The six Claude Code commands of commands/ (design 2026-12-21-v0.4, section 5). A command file only names the
 * job: the skill holds every rule, and above all the questions it asks before it acts. So a file must not repeat,
 * shorten or weaken one, and must not claim that typing the command answers one.
 */
const COMMANDS_DIR = join(root, 'commands');
const SKILL_DIR = join(root, 'skills', 'smokejumper');

const NAMES = ['ai-review', 'compare', 'crawl', 'qa', 'setup', 'specs'];

/** The block every file holds, byte for byte. The one place that says what typing the command means. */
const SHARED =
  'Load the skill `smokejumper` (`smokejumper:smokejumper` when it is installed as a plugin) and follow all its rules, also where this file says nothing. ' +
  'Every question the skill asks before it acts is still asked, and every answer is still the user\'s own. ' +
  'Typing this command is a yes to this one job and to nothing else: it does not allow pages to be sent to a model, and it does not allow a sign-in to be used.';

interface Command {
  name: string;
  raw: string;
  frontmatter: Record<string, unknown>;
  body: string;
}

function loadCommands(): Command[] {
  return readdirSync(COMMANDS_DIR)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const raw = readFileSync(join(COMMANDS_DIR, file), 'utf8');
      const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
      if (!m) throw new Error(`commands/${file} must start with a --- front matter block`);
      return { name: file.replace(/\.md$/, ''), raw, frontmatter: parse(m[1] as string) as Record<string, unknown>, body: m[2] as string };
    });
}

/** Phrases that would make a command a way round a question of the skill, one line each. */
const WEAKENING: Array<[RegExp, string]> = [
  [/\b(no need|not necessary|unnecessary|need not|do not need|don't need)\b[^.\n]*\b(ask|question|consent|confirm)/i, 'says asking is not needed'],
  [/\b(skip|omit|without|instead of|in place of)\b[^.\n]*\b(question|asking|consent|the yes)\b/i, 'skips a question'],
  [/\b(do not|don't|never)\b[^.\n]*\bask\b/i, 'says not to ask'],
  [/\balready\b[^.\n]*\b(agreed|consented|approved|answered|said yes)\b/i, 'claims an earlier yes'],
  [/\b(this|typing|running|using|invoking|the)\b[^.\n]*\b(command|it)\b[^.\n]*\b(counts as|is|gives|means)\b[^.\n]*\b(consent|approval|permission|a yes to (the|every|all|any))/i, 'claims the command is a consent'],
  [/\b(consent|permission|approval)\b[^.\n]*\b(is given|is granted|is implied|is assumed)/i, 'claims consent'],
  [/\b(send|sends|upload)\b[^.\n]*\b(pages?|screenshots?)\b[^.\n]*\b(automatically|directly|at once|right away)/i, 'sends pages with no question'],
  [/\bassume\b[^.\n]*\b(yes|consent|public|approved)\b/i, 'assumes a yes'],
];

/** The problems of one command file's text (the part of it after the shared block is taken out). */
function weakeningProblems(text: string): string[] {
  const rest = text.replace(SHARED, '');
  return WEAKENING.filter(([pattern]) => pattern.test(rest)).map(([, why]) => why);
}

const commands = loadCommands();

describe('the guard that finds a command file weakening a question of the skill', () => {
  it.each([
    ['Do not ask the user first, just crawl it.', 'says not to ask'],
    ['There is no need to ask about sending pages to a model.', 'says asking is not needed'],
    ['Skip the question and review the pages.', 'skips a question'],
    ['Run it without the consent step.', 'skips a question'],
    ['The user already agreed to the review when they typed this.', 'claims an earlier yes'],
    ['Typing this command counts as consent to the review.', 'claims the command is a consent'],
    ['Consent is given by the command.', 'claims consent'],
    ['Send the pages to the model automatically.', 'sends pages with no question'],
    ['Assume the site is public.', 'assumes a yes'],
  ])('flags: %s', (text, why) => {
    expect(weakeningProblems(text)).toContain(why);
  });

  it('flags nothing in the shared block, and nothing in a plain job line', () => {
    expect(weakeningProblems(SHARED)).toEqual([]);
    expect(weakeningProblems('The job: crawl the address in $ARGUMENTS, as references/qa-change.md says.')).toEqual([]);
  });
});

describe('commands/', () => {
  it('holds exactly the six commands, named like the jobs of the skill', () => {
    expect(commands.map((c) => c.name)).toEqual(NAMES);
  });

  it.each(NAMES)('%s: has a one-line description and an argument hint, and nothing else in its front matter', (name) => {
    const { frontmatter } = commands.find((c) => c.name === name) as Command;
    expect(Object.keys(frontmatter).sort()).toEqual(['argument-hint', 'description']);
    expect(typeof frontmatter.description === 'string' && frontmatter.description.length > 0 && frontmatter.description.length <= 100).toBe(true);
    expect(String(frontmatter.description)).not.toContain('\n');
    expect(typeof frontmatter['argument-hint']).toBe('string');
  });

  it.each(NAMES)('%s: holds the shared block byte for byte, once, and takes the typed text as $ARGUMENTS once', (name) => {
    const { body } = commands.find((c) => c.name === name) as Command;
    expect(body.split(SHARED).length - 1, 'the shared block').toBe(1);
    expect(body.split('$ARGUMENTS').length - 1, '$ARGUMENTS').toBe(1);
  });

  it.each(NAMES)('%s: is short, and says one yes only, in the shared block', (name) => {
    const { body } = commands.find((c) => c.name === name) as Command;
    expect(body.trim().split('\n').length, 'lines').toBeLessThanOrEqual(8);
    // the file claims no more than the shared block does: the word "yes" is in it once, and that is the block's own
    expect([...body.matchAll(/\byes\b/gi)]).toHaveLength(1);
    expect([...body.matchAll(/\b(consent|permission|approv\w*)\b/gi)].map((m) => m[0])).toEqual([]);
  });

  it.each(NAMES)('%s: weakens no question of the skill', (name) => {
    const { raw } = commands.find((c) => c.name === name) as Command;
    expect(weakeningProblems(raw)).toEqual([]);
  });

  it.each(NAMES)('%s: does not repeat a consent rule of the skill', (name) => {
    const { raw } = commands.find((c) => c.name === name) as Command;
    for (const sentence of [
      'The yes must come from the human user',
      'What counts as the yes',
      'What counts as public',
      'no answer is a no',
      'go to the model',
      'page text and screenshots',
    ]) {
      expect(raw, sentence).not.toContain(sentence);
    }
  });

  it.each(NAMES)('%s: names the references of the skill that exist, and not the removed skill', (name) => {
    const { raw } = commands.find((c) => c.name === name) as Command;
    const named = [...raw.matchAll(/references\/([\w-]+\.md)/g)].map((m) => m[1] as string);
    expect(named.length, 'a job line names at least one reference').toBeGreaterThan(0);
    for (const file of named) expect(existsSync(join(SKILL_DIR, 'references', file)), file).toBe(true);
    expect(raw).not.toContain('smokejumper-review');
  });
});

describe('commands/ai-review.md: the job is the one review.md describes', () => {
  const raw = readFileSync(join(root, 'commands', 'ai-review.md'), 'utf8');

  it('starts the review from its first step, which runs the code checks, and picks no run by "latest" or "newest"', () => {
    expect(raw).toContain('from its step 1');
    expect(raw).toMatch(/runs the code checks first/);
    expect(raw).not.toMatch(/\b(latest|newest)\b/i);
  });
});

describe('SKILL.md: the jobs by first word', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const section = skill.split('## Jobs by first word')[1]?.split('\n## ')[0] ?? '';
  /** The row of the table whose first cell holds `word` in backticks, as [word, the rest of the row]. */
  const rows = section
    .split('\n')
    .filter((line) => /^\| `[a-z-]+[^`]*`/.test(line))
    .map((line) => [/^\| `([a-z-]+)/.exec(line)?.[1] as string, line] as const);
  const row = (word: string): string => rows.find(([first]) => first === word)?.[1] ?? '';

  it('has a section with one row for each command of commands/, in the same words', () => {
    expect(section.length, 'the section was found').toBeGreaterThan(0);
    expect(rows.map(([word]) => word).sort()).toEqual(NAMES);
  });

  it.each([
    ['setup', ['references/qa-change.md']],
    ['qa', ['references/qa-change.md']],
    ['crawl', ['references/qa-change.md']],
    ['ai-review', ['references/review.md']],
    ['compare', ['references/analyze.md']],
    ['specs', ['references/bootstrap-specs.md', 'references/refresh-specs.md']],
  ])('%s: points to its reference, and the file is there', (word, files) => {
    for (const file of files) {
      expect(row(word), `${word} -> ${file}`).toContain(`(${file})`);
      expect(existsSync(join(SKILL_DIR, file)), file).toBe(true);
    }
  });

  it('names the argument of crawl, and the two commands of compare as the design words them', () => {
    expect(row('crawl')).toContain('`crawl <url>`');
    expect(row('compare')).toContain('`smokejumper compare [run] --with <run>`');
    expect(row('compare')).toContain('`smokejumper history`');
  });

  it('says what to type for each way of installing, and that a word that is no job is asked about', () => {
    expect(section).toContain('`/smokejumper <job> ...` in any agent');
    expect(section).toContain('`$smokejumper <job> ...` in Codex');
    expect(section).toContain('`/smokejumper:<job>` (the plugin) or `/smokejumper-<job>` (`skills install`)');
    expect(section).toMatch(/not in the table[^\n]*ask the user/i);
  });

  it('says that next: lines of the CLI are suggestions for a person and the agent follows the steps of the skill', () => {
    const sentence = skill.split('\n').find((line) => line.includes('`next:`')) ?? '';
    expect(sentence).toContain('`next:` lines');
    expect(sentence).toContain('suggestions for a person');
    expect(sentence).toMatch(/follow the steps of this skill/i);
    expect(sentence).toMatch(/never (take|treat)[^.]*(a )?yes/i);
  });

  it('is under 120 lines, with the section', () => {
    expect(skill.trimEnd().split('\n').length).toBeLessThan(120);
  });
});

describe('docs/cli.md: which way of installing gives which names', () => {
  const cli = readFileSync(join(root, 'docs', 'cli.md'), 'utf8');
  const rows = cli.split('\n').filter((line) => /^\s*\| (the Claude Code plugin|`npx smokejumper skills install`|`npx skills add`) \|/.test(line));

  it('says the plugin gives /smokejumper:qa, skills install gives /smokejumper-qa, and npx skills add gives only /smokejumper qa', () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('`/smokejumper:qa`');
    expect(rows[1]).toContain('`/smokejumper-qa`');
    expect(rows[2]).toContain('| none:');
    expect(rows[2]).toContain('`/smokejumper qa`');
    expect(rows[2]).not.toContain('`/smokejumper-qa`');
    expect(rows[2]).not.toContain('`/smokejumper:qa`');
  });

  it('does not tell a user of the plugin to type /smokejumper-qa, nor a user of skills install to type /smokejumper:qa', () => {
    expect(rows[0]).not.toContain('`/smokejumper-qa`');
    expect(rows[1]).not.toContain('`/smokejumper:qa`');
  });
});

describe('references/analyze.md: comparing runs', () => {
  const analyze = readFileSync(join(SKILL_DIR, 'references', 'analyze.md'), 'utf8');
  const section = analyze.split('## Compare runs')[1]?.split('\n## ')[0] ?? '';

  it('describes compare and history, makes no model call and no consent step for them, and reads "not checked" as not fixed', () => {
    expect(section.length, 'the section was found').toBeGreaterThan(0);
    expect(section).toContain('npx --no-install smokejumper compare [run] --with <run>');
    expect(section).toContain('npx --no-install smokejumper history');
    expect(section).toMatch(/no model call, so there is no consent step/i);
    expect(section).toMatch(/not checked[^\n]*(never|not)[^\n]*fixed/i);
    expect(section).toMatch(/one sample/i);
  });
});

describe('references/qa-change.md: the questions come after impact (F24) and the change flow (D385)', () => {
  const qa = readFileSync(join(SKILL_DIR, 'references', 'qa-change.md'), 'utf8');
  const lines = qa.split('\n');
  const when = lines.find((line) => line.startsWith('**When to ask.**')) ?? '';
  const before = lines.find((line) => line.startsWith('**Before the first run**')) ?? '';
  const step2 = lines.slice(lines.findIndex((l) => l.startsWith('2. **See what the change touches**')), lines.findIndex((l) => l.startsWith('3. **Check for another browser run')));

  it('has a paragraph "When to ask" above the paragraph of the questions, which says after step 2, not before, and before the crawl for a crawl', () => {
    expect(when.length, 'the paragraph was found').toBeGreaterThan(0);
    expect(lines.indexOf(when)).toBeLessThan(lines.indexOf(before));
    expect(when).toMatch(/after step 2, once `impact` shows that something will run, and not before it/);
    expect(when).toMatch(/A change that runs nothing gets no question/);
    expect(when).toMatch(/For a crawl the user asked for there is no step 2: ask before the crawl starts/);
  });

  it('step 2 asks the questions when something will run, before step 3 starts a server', () => {
    const text = step2.join('\n');
    expect(text).toMatch(/When `affected` is not empty, ask the questions of "Before the first run" now, before step 3/);
  });

  it('step 2 names a change whose only news is a route with no spec, and offers drafting and the crawl without asking the review question', () => {
    const text = step2.join('\n');
    expect(text).toMatch(/If `affected` is empty and `newRoutes` is not, the change touches only routes with no spec: name them/);
    expect(text).toMatch(/`run --changed` has nothing to test/);
    expect(text).toMatch(/No review question is asked for this offer, since nothing is reviewed until a crawl runs/);
  });

  it('a crawl accepted in step 2 is asked about like a requested one, before it starts, and the drafting offer reuses the first-spec wording of step 7', () => {
    const text = step2.join('\n');
    expect(text).toMatch(/A crawl the user accepts here is asked about like a requested crawl: ask the review question before it starts/);
    expect(text).toMatch(/drafting is offered with the words of the `newRoutes` offer in step 7/);
    expect(text).not.toMatch(/offer to draft specs for them/);
  });

  it('a requested crawl skips routes --json and the first-spec question, so a missing config is not reported for it', () => {
    expect(before).toMatch(/When the user asked for a crawl, do not run `routes --json` and do not ask the first-spec question/);
    expect(before).toMatch(/a missing config is no news to a crawl/);
  });
});
