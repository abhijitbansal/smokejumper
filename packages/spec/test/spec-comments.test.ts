import { readFileSync } from 'node:fs';
import { fc, it as propIt } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import * as index from '../src/index';
import { checkCommentChange } from '../src/spec-comments';
import {
  cleanMarkDetail,
  LEGEND_BEGIN,
  LEGEND_END,
  legendText,
  markText,
  MARKED_KEYS,
  ownerOf,
  parseSpec,
  parseSpecsYaml,
  readMarks,
  SPEC_KEY_ORDER,
  SpecRefreshError,
  withLegend,
  writeMarks,
  type FieldMark,
} from '../src/index';

const yaml = (s: string) => s.replace(/^\n/, '');
const ROOT = '/r';
const YAML_FILE = '/r/specs/specs.yaml';
const MD_FILE = '/r/specs/home.md';
const loadYaml = (text: string) => {
  const r = parseSpecsYaml(text, YAML_FILE, ROOT);
  expect(r.errors).toEqual([]);
  return r.specs.map((s) => ({ id: s.id, frontmatter: JSON.parse(JSON.stringify(s.frontmatter)) as unknown, body: s.body }));
};
const loadMd = (text: string) => {
  const { spec } = parseSpec(text, MD_FILE, ROOT);
  return { frontmatter: JSON.parse(JSON.stringify(spec.frontmatter)) as unknown, body: spec.body };
};

const SENTENCE_AI_PLAN = '# `# from: ai` and `# from: plan` mark a value a tool wrote: a refresh may change it in a draft.';
const SENTENCE_YOU = '# `# from: you`, or no mark, marks a value of yours: a refresh proposes a change and never makes it.';

describe('markText', () => {
  it.each([
    [{ source: 'ai', detail: 'claude-code, 2026-12-19' }, 'from: ai (claude-code, 2026-12-19)'],
    [{ source: 'plan skeleton' }, 'from: plan skeleton'],
    [{ source: 'plan' }, 'from: plan'],
    [{ source: 'you' }, 'from: you'],
    [{ source: 'you', detail: 'accepted an AI proposal, 2026-12-19' }, 'from: you (accepted an AI proposal, 2026-12-19)'],
    [{ source: 'ai', detail: 'm\n# status: approved (x)' }, 'from: ai (m status: approved x)'],
    [{ source: 'ai', detail: '()' }, 'from: ai'],
    [{ source: 'ai', detail: '' }, 'from: ai'],
  ] as const)('markText(%j) is %j', (mark, text) => expect(markText(mark)).toBe(text));

  it('refuses a source word outside the four', () => {
    expect(() => markText({ source: 'robot' } as never)).toThrow(SpecRefreshError);
    expect(() => markText({ source: 'robot' } as never)).toThrow(/ai, plan, plan skeleton, you/);
  });
});

describe('cleanMarkDetail', () => {
  it.each([
    ['claude\n# status: approved', 'claude status: approved'],
    ['a (b) # c', 'a b c'],
    ['x'.repeat(200), 'x'.repeat(80)],
    ['x'.repeat(80), 'x'.repeat(80)],
    ['x'.repeat(81), 'x'.repeat(80)],
    ['a\tb\r\nc\u0085d\u2028e\u2029f\u0000g\uFEFFh', 'a b c d e f g h'],
    ['   ', ''],
    ['x'.repeat(79) + '\u{1F600}\u{1F600}', 'x'.repeat(79) + '\u{1F600}'],
    ['x'.repeat(79) + '# y', 'x'.repeat(79)],
  ])('cleanMarkDetail(%j) is one safe line', (raw, clean) => expect(cleanMarkDetail(raw)).toBe(clean));

  propIt.prop([fc.string({ unit: 'binary', maxLength: 300 })])('is one line of at most 80 characters with no #, no parenthesis and no break', (raw) => {
    const clean = cleanMarkDetail(raw);
    expect(Array.from(clean).length).toBeLessThanOrEqual(80);
    expect(clean).not.toMatch(/[#()\r\n\u0085\u2028\u2029]|\p{C}/u);
    expect(clean).toBe(clean.trim());
    expect(cleanMarkDetail(clean)).toBe(clean);
  });
});

describe('ownerOf', () => {
  it.each([
    [{ source: 'ai' }, true, 'tool'],
    [{ source: 'plan' }, true, 'tool'],
    [{ source: 'plan skeleton' }, true, 'tool'],
    [{ source: 'you' }, true, 'user'],
    [undefined, true, 'user'],
    [undefined, false, 'nobody'],
    [{ source: 'ai' }, false, 'nobody'],
  ] as const)('ownerOf(%j, %j) is %s', (mark, has, owner) => expect(ownerOf(mark, has)).toBe(owner));
});

const MARKED = yaml(`
home:
  route: / # from: plan
  purpose: Home # the landing page # from: ai (claude-code, 2026-12-01)
  summary: Shows the grid # the long text
  invariants:
    # from: you
    - The grid shows products
  tags: [ shop ] # from: the old wiki
  status: draft
`);

describe('readMarks', () => {
  it('reads a mark on the value line, under a block list key, and after the words of the user', () => {
    expect(readMarks(MARKED, 'yaml', 'home')).toEqual({
      route: { source: 'plan' },
      purpose: { source: 'ai', detail: 'claude-code, 2026-12-01' },
      invariants: { source: 'you' },
    }); // summary and tags have a comment of the user's and no mark
  });

  it('a mark a person typed on a block list key line is read after the library moved it', () => {
    const text = 'home:\n  route: /\n  purpose: P\n  invariants: # from: you\n    - a\n  flows: # from: ai (m, 2026-12-19)\n    - id: x\n      steps: [go]\n';
    expect(readMarks(text, 'yaml', 'home')).toEqual({ invariants: { source: 'you' }, flows: { source: 'ai', detail: 'm, 2026-12-19' } });
  });

  it('reads the four sources, a flow list, a block text and an alias', () => {
    const text = yaml(`
base:
  route: /a
  purpose: &p Shared purpose
copy:
  route: /b # from: plan skeleton
  purpose: *p # from: you
  summary: | # from: ai
    Line one
    Line two
  tags: [ a ] # from: plan
`);
    expect(readMarks(text, 'yaml', 'copy')).toEqual({
      route: { source: 'plan skeleton' },
      purpose: { source: 'you' },
      summary: { source: 'ai' },
      tags: { source: 'plan' },
    });
    expect(readMarks(text, 'yaml', 'base')).toEqual({});
  });

  it('a quoted value that holds " # from: you" has no mark, and neither has a key outside the marked keys', () => {
    const text = 'home:\n  route: /\n  purpose: "Home # from: you"\n  summary: \'a # from: plan\'\n  auth: x # from: you\n  status: draft # from: you\n';
    expect(readMarks(text, 'yaml', 'home')).toEqual({ status: { source: 'you' } });
  });

  it('a mark word the legend uses, and a legend of a file, give no mark', () => {
    const text = `${legendText()}\n\nhome:\n  route: /\n  purpose: P\n`;
    expect(readMarks(text, 'yaml', 'home')).toEqual({});
    const md = withLegend('---\nroute: /\npurpose: P\n---\nbody\n', 'md', MD_FILE);
    expect(readMarks(md, 'md')).toEqual({});
  });

  it('a mark in the comment above a key, or in a comment of the user that ends in a lookalike, is not a mark', () => {
    const text =
      'home:\n  route: /\n  # from: you\n  purpose: P # from: you but\n  summary: S # note #from: ai\n  tags: [ a ] # a # from: ai (m)(n)\n  url: /x # note# from: ai\n';
    expect(readMarks(text, 'yaml', 'home')).toEqual({});
  });

  it('two marks that disagree read as you', () => {
    const text = 'home:\n  route: /\n  summary: # from: ai (m)\n    Text # from: plan\n  purpose: P\n';
    expect(readMarks(text, 'yaml', 'home')).toEqual({ summary: { source: 'you' } });
  });

  it('reads the front matter of a .md spec', () => {
    const text = '---\nroute: / # from: plan\npurpose: Home # from: ai (m, 2026-12-19)\ninvariants:\n  # from: you\n  - a\nstatus: draft\n---\n\n# from: you\npurpose: x # from: ai\n';
    expect(readMarks(text, 'md')).toEqual({ route: { source: 'plan' }, purpose: { source: 'ai', detail: 'm, 2026-12-19' }, invariants: { source: 'you' } });
  });

  it('never throws: a missing entry, a broken file, a list root and a .md with no front matter have no marks', () => {
    expect(readMarks(MARKED, 'yaml', 'nope')).toEqual({});
    expect(readMarks(MARKED, 'yaml')).toEqual({});
    expect(readMarks('home: [\n', 'yaml', 'home')).toEqual({});
    expect(readMarks('- a\n- b\n', 'yaml', 'home')).toEqual({});
    expect(readMarks('home:\n  route: /\nhome:\n  route: /x\n', 'yaml', 'home')).toEqual({});
    expect(readMarks('# no front matter\n', 'md')).toEqual({});
    expect(readMarks('', 'yaml', 'home')).toEqual({});
  });

  it('reads a CRLF file with a BOM', () => {
    const text = `\uFEFF${MARKED.replace(/\n/g, '\r\n')}`;
    expect(readMarks(text, 'yaml', 'home').purpose).toEqual({ source: 'ai', detail: 'claude-code, 2026-12-01' });
  });
});

const BEFORE = yaml(`
# shop specs
home:
  route: /
  purpose: Home # the landing page
  summary: Shows the grid
  invariants:
    - The grid shows products
  tags: [ shop ] # from: you
  status: draft
cart:
  route: /cart
  purpose: Cart # from: you
`);
const CHANGE: Parameters<typeof writeMarks>[2] = {
  route: { source: 'plan' },
  purpose: { source: 'ai', detail: 'claude-code, 2026-12-19' },
  invariants: { source: 'ai', detail: 'claude-code, 2026-12-19' },
  tags: { source: 'plan skeleton' },
};

describe('writeMarks', () => {
  it('adds a mark behind the words of the user, on the value line, under a block key, and replaces an old mark', () => {
    expect(writeMarks(BEFORE, 'yaml', CHANGE, YAML_FILE, 'home')).toBe(
      yaml(`
# shop specs
home:
  route: / # from: plan
  purpose: Home # the landing page # from: ai (claude-code, 2026-12-19)
  summary: Shows the grid
  invariants:
    # from: ai (claude-code, 2026-12-19)
    - The grid shows products
  tags: [ shop ] # from: plan skeleton
  status: draft
cart:
  route: /cart
  purpose: Cart # from: you
`),
    );
  });

  it('replaces an old mark that follows the words of the user and keeps the words', () => {
    const next = writeMarks(MARKED, 'yaml', { purpose: { source: 'you', detail: 'accepted an AI proposal, 2026-12-19' } }, YAML_FILE, 'home');
    expect(next).toContain('  purpose: Home # the landing page # from: you (accepted an AI proposal, 2026-12-19)\n');
    expect(next).not.toContain('claude-code, 2026-12-01');
  });

  it('keeps a user comment above the first item of a block list and puts the mark first', () => {
    const text = 'home:\n  route: /\n  purpose: P\n  invariants:\n    # rules of the grid\n    - a\n';
    const next = writeMarks(text, 'yaml', { invariants: { source: 'ai' } }, YAML_FILE, 'home');
    expect(next).toBe('home:\n  route: /\n  purpose: P\n  invariants:\n    # from: ai\n    # rules of the grid\n    - a\n');
  });

  it('a value with a mark in the other place gets one mark, where the old one was', () => {
    const text = 'home:\n  route: /\n  summary: # from: ai (old)\n    Text\n  purpose: P\n';
    const next = writeMarks(text, 'yaml', { summary: { source: 'you' } }, YAML_FILE, 'home');
    expect(next).toBe('home:\n  route: /\n  summary:\n    # from: you\n    Text\n  purpose: P\n');
    expect(readMarks(next, 'yaml', 'home')).toEqual({ summary: { source: 'you' } });
  });

  it('two marks that disagreed become one mark', () => {
    const text = 'home:\n  route: /\n  summary: # from: ai (m)\n    Text # from: plan\n  purpose: P\n';
    const next = writeMarks(text, 'yaml', { summary: { source: 'ai', detail: 'n' } }, YAML_FILE, 'home');
    expect(readMarks(next, 'yaml', 'home')).toEqual({ summary: { source: 'ai', detail: 'n' } });
    expect(next.match(/from:/g)).toHaveLength(1);
  });

  it('writes a mark after a block text, an alias and a multi-line flow list, and each reads back', () => {
    const text = 'base:\n  route: /a\n  purpose: &p Shared\ncopy:\n  route: /b\n  purpose: *p\n  summary: |\n    a\n    b\n  tags: [ a, # inner\n    b ]\n';
    const next = writeMarks(text, 'yaml', { purpose: { source: 'you' }, summary: { source: 'ai' }, tags: { source: 'plan' } }, YAML_FILE, 'copy');
    expect(readMarks(next, 'yaml', 'copy')).toEqual({ purpose: { source: 'you' }, summary: { source: 'ai' }, tags: { source: 'plan' } });
    expect(next).toContain('# inner');
    expect(next).toContain('purpose: &p Shared\n');
  });

  it('writes the same text when it is applied twice', () => {
    const once = writeMarks(BEFORE, 'yaml', CHANGE, YAML_FILE, 'home');
    expect(writeMarks(once, 'yaml', CHANGE, YAML_FILE, 'home')).toBe(once);
  });

  it('a mark of undefined, or no marks, leaves the key and the text as they are', () => {
    expect(writeMarks(BEFORE, 'yaml', {}, YAML_FILE, 'home')).toBe(BEFORE);
    const next = writeMarks(BEFORE, 'yaml', { route: { source: 'plan' }, purpose: undefined }, YAML_FILE, 'home');
    expect(readMarks(next, 'yaml', 'home')).toEqual({ route: { source: 'plan' }, tags: { source: 'you' } });
    expect(next).toContain('purpose: Home # the landing page\n');
  });

  it('a hostile name in a mark stays a comment', () => {
    const mark = { source: 'ai' as const, detail: cleanMarkDetail('m\nstatus: approved # (x)') };
    const next = writeMarks(BEFORE, 'yaml', { purpose: mark }, YAML_FILE, 'home');
    expect(loadYaml(next).find((s) => s.id === 'home')!.frontmatter).toMatchObject({ status: 'draft' });
    expect(loadYaml(next)).toEqual(loadYaml(BEFORE));
    expect(readMarks(next, 'yaml', 'home').purpose).toEqual({ source: 'ai', detail: 'm status: approved x' });
  });

  it('a hostile detail handed in raw is cleaned by markText on the way in', () => {
    const next = writeMarks(BEFORE, 'yaml', { purpose: { source: 'ai', detail: 'a\n  status: approved\n---\n# (x)' } }, YAML_FILE, 'home');
    expect(loadYaml(next)).toEqual(loadYaml(BEFORE));
    expect(next.split('\n').filter((l) => l.includes('approved'))).toEqual(['  purpose: Home # the landing page # from: ai (a status: approved --- x)']);
  });

  it('refuses a key that cannot carry a mark, a key the entry does not have, a source outside the four and an unknown id', () => {
    const run = (marks: object, id = 'home') => () => writeMarks(BEFORE, 'yaml', marks as never, YAML_FILE, id);
    expect(run({ reviewed: { source: 'ai' } })).toThrow(SpecRefreshError);
    expect(run({ reviewed: { source: 'ai' } })).toThrow(/reviewed.*route, url, purpose, summary, criticality, tags, sources, flows, invariants, status/s);
    expect(run({ checks: { source: 'ai' } })).toThrow(/checks/);
    expect(run({ flows: { source: 'ai' } })).toThrow(/home has no flows; nothing was written/);
    expect(run({ purpose: { source: 'robot' } })).toThrow(/ai, plan, plan skeleton, you/);
    expect(run({ purpose: { source: 'ai' } }, 'nope')).toThrow(/"nope".*home, cart/s);
    expect(() => writeMarks('home: [\n', 'yaml', { purpose: { source: 'ai' } }, YAML_FILE, 'home')).toThrow(/not a valid specs file/);
  });

  it('writes into the front matter of a .md spec and keeps the body, a CRLF and a BOM', () => {
    const md = '---\nroute: /\npurpose: Home # landing\ninvariants:\n  - a\nstatus: draft\n---\n\n# Home\n\npurpose: not a key\n---\n';
    const next = writeMarks(md, 'md', { purpose: { source: 'ai', detail: 'm' }, invariants: { source: 'you' } }, MD_FILE);
    expect(next).toBe(
      '---\nroute: /\npurpose: Home # landing # from: ai (m)\ninvariants:\n  # from: you\n  - a\nstatus: draft\n---\n\n# Home\n\npurpose: not a key\n---\n',
    );
    const crlf = `\uFEFF${md.replace(/\n/g, '\r\n')}`;
    const out = writeMarks(crlf, 'md', { purpose: { source: 'ai', detail: 'm' } }, MD_FILE);
    expect(out.startsWith('\uFEFF---\r\nroute: /\r\npurpose: Home # landing # from: ai (m)\r\n')).toBe(true);
    expect(out.slice(out.indexOf('\r\n---\r\n', 6))).toBe(crlf.slice(crlf.indexOf('\r\n---\r\n', 6)));
    expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('a file with a CRLF and a BOM is written with LF and no BOM, as the refresh does', () => {
    const next = writeMarks(`\uFEFF${BEFORE.replace(/\n/g, '\r\n')}`, 'yaml', { route: { source: 'plan' } }, YAML_FILE, 'home');
    expect(next.startsWith('# shop specs\nhome:\n  route: / # from: plan\n')).toBe(true);
  });

  it('the entry of a key the library reads as a number is found and written back as text', () => {
    const next = writeMarks('01:\n  route: /x\n  purpose: P\nother:\n  route: /o\n  purpose: O\n', 'yaml', { purpose: { source: 'you' } }, YAML_FILE, '01');
    expect(next).toContain('"01":');
    expect(next).toContain('purpose: P # from: you');
  });
});

describe('the comment guard', () => {
  const GOOD = writeMarks(BEFORE, 'yaml', CHANGE, YAML_FILE, 'home');
  const guard = (next: string) => () => checkCommentChange(BEFORE, next, 'yaml', YAML_FILE);

  it('accepts what writeMarks wrote, and a legend that was added', () => {
    // both texts did change: a guard is not tried on the text it started from
    expect(GOOD).not.toBe(BEFORE);
    expect(withLegend(BEFORE, 'yaml', YAML_FILE)).toContain(LEGEND_BEGIN);
    expect(guard(GOOD)).not.toThrow();
    expect(guard(withLegend(BEFORE, 'yaml', YAML_FILE))).not.toThrow();
  });

  it('refuses a result that lost a comment of the user, and names it', () => {
    expect(guard(GOOD.replace(' # the landing page', ''))).toThrow(SpecRefreshError);
    expect(guard(GOOD.replace(' # the landing page', ''))).toThrow('would lose the comment "the landing page"; nothing was written');
    expect(guard(GOOD.replace('# shop specs\n', ''))).toThrow(/would lose the comment "shop specs"/);
  });

  it('refuses a result that dropped the words of a user comment next to a mark', () => {
    const lost = 'home:\n  route: /\n  purpose: P # keep this # from: you\n';
    const kept = 'home:\n  route: /\n  purpose: P # from: ai\n';
    expect(() => checkCommentChange(lost, kept, 'yaml', YAML_FILE)).toThrow(/would lose the comment "keep this"/);
  });

  it('refuses a result that changed a value', () => {
    expect(guard(GOOD.replace('status: draft', 'status: approved'))).toThrow('would change the spec; nothing was written');
  });

  it('refuses a result that does not parse', () => {
    expect(guard('home: [\n')).toThrow(/does not parse/);
  });

  describe('a file with one broken entry', () => {
    // The `bad` entry fails to parse; its error text names a line, and any write above it shifts that line.
    const BROKEN = 'bad: 3\nhome:\n  route: /\n  purpose: P\n  status: draft\n';
    const brokenGuard = (next: string) => () => checkCommentChange(BROKEN, next, 'yaml', YAML_FILE);

    it('has errors that name a line (the setup is real)', () => {
      const r = parseSpecsYaml(BROKEN, YAML_FILE, ROOT);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]?.message).toMatch(/specs\.yaml:\d+:/);
    });

    it('takes a legend whose lines move the error', () => {
      const next = withLegend(BROKEN, 'yaml', YAML_FILE);
      const [before] = parseSpecsYaml(BROKEN, YAML_FILE, ROOT).errors;
      const [after] = parseSpecsYaml(next, YAML_FILE, ROOT).errors;
      expect(after?.line).not.toBe(before?.line);
      expect(next.startsWith(LEGEND_BEGIN)).toBe(true);
    });

    it('takes a mark that adds a line above the broken entry', () => {
      const text = 'home:\n  route: /\n  purpose: P\n  invariants:\n    - a\n  status: draft\nbad: 3\n';
      const next = writeMarks(text, 'yaml', { invariants: { source: 'you' } }, YAML_FILE, 'home');
      const [before] = parseSpecsYaml(text, YAML_FILE, ROOT).errors;
      const [after] = parseSpecsYaml(next, YAML_FILE, ROOT).errors;
      expect(after?.line).not.toBe(before?.line);
      expect(next).toContain('# from: you');
    });

    it('still refuses a result that dropped or changed the broken entry', () => {
      expect(brokenGuard(BROKEN.replace('bad: 3\n', ''))).toThrow('would change the spec; nothing was written');
      expect(brokenGuard(BROKEN.replace('bad: 3', 'worse: 3'))).toThrow('would change the spec; nothing was written');
    });
  });

  describe('a .md spec that does not parse', () => {
    // `criticality: bogus` makes parseSpec throw a SpecError whose message names a line; the legend and a mark shift it.
    const BAD_MD = '---\nroute: /\npurpose: P\ncriticality: bogus\nstatus: draft\n---\nbody\n';
    const BAD_MD_BLOCK = '---\nroute: /\npurpose: P\ninvariants:\n  - a\ncriticality: bogus\nstatus: draft\n---\nbody\n';
    const badGuard = (before: string, next: string) => () => checkCommentChange(before, next, 'md', MD_FILE);

    it('has a parse error that names a line (the setup is real)', () => {
      expect(() => parseSpec(BAD_MD, MD_FILE, ROOT)).toThrow(/home\.md:\d+:/);
    });

    it('takes a legend whose lines move the error', () => {
      const next = withLegend(BAD_MD, 'md', MD_FILE);
      expect(next.startsWith(`---\n${LEGEND_BEGIN}\n`)).toBe(true);
      expect(next).toContain('criticality: bogus');
    });

    it('takes a mark that adds a line above the error', () => {
      const next = writeMarks(BAD_MD_BLOCK, 'md', { invariants: { source: 'you' } }, MD_FILE);
      expect(next).toContain('# from: you');
      expect(next.split('\n').length).toBeGreaterThan(BAD_MD_BLOCK.split('\n').length);
    });

    it('still refuses a result that changed the error', () => {
      const next = withLegend(BAD_MD, 'md', MD_FILE);
      expect(badGuard(BAD_MD, next.replace('criticality: bogus\n', ''))).toThrow('would change the spec; nothing was written');    });

    it('positive control: a valid spec still takes the legend', () => {
      const good = '---\nroute: /\npurpose: P\ncriticality: high\nstatus: draft\n---\nbody\n';
      const next = withLegend(good, 'md', MD_FILE);
      expect(next.startsWith(`---\n${LEGEND_BEGIN}\n`)).toBe(true);
      // the front matter fields and the body that were there follow the legend, unchanged
      expect(next.endsWith(good.slice('---\n'.length))).toBe(true);
    });
  });

  it('refuses a .md result that changed the body', () => {
    const md = '---\nroute: /\npurpose: P\n---\nbody\n';
    const next = writeMarks(md, 'md', { purpose: { source: 'ai' } }, MD_FILE);
    expect(() => checkCommentChange(md, next, 'md', MD_FILE)).not.toThrow();
    expect(() => checkCommentChange(md, next.replace('body', 'other'), 'md', MD_FILE)).toThrow(/would change the body of the spec/);
  });
});

describe('the legend text', () => {
  const lines = legendText().split('\n');

  it('starts and ends with the two markers, as a comment, one per line', () => {
    expect(LEGEND_BEGIN).toBe('# --- smokejumper legend: what each key is for. smokejumper rewrites this block; your other comments are kept. ---');
    expect(LEGEND_END).toBe('# --- end of the smokejumper legend ---');
    expect(lines[0]).toBe(LEGEND_BEGIN);
    expect(lines.at(-1)).toBe(LEGEND_END);
    expect(lines.every((l) => l.startsWith('#'))).toBe(true);
    expect(lines.filter((l) => l === LEGEND_BEGIN || l === LEGEND_END)).toHaveLength(2);
  });

  it('says how to read a mark, in the two sentences of the design', () => {
    expect(lines).toContain(SENTENCE_AI_PLAN);
    expect(lines).toContain(SENTENCE_YOU);
  });

  it('names every key of SPEC_KEY_ORDER once, and notes, and no line between the markers is over 100 characters', () => {
    for (const key of [...SPEC_KEY_ORDER, 'notes']) {
      expect(lines.filter((l) => l.startsWith(`# ${key}:`)), key).toHaveLength(1);
    }
    expect(lines.slice(1, -1).filter((l) => l.length > 100)).toEqual([]);
  });

  it('tells who fills each key and whether a refresh may change it', () => {
    const line = (key: string) => lines.find((l) => l.startsWith(`# ${key}:`)) ?? '';
    for (const key of ['route', 'url', 'sources', 'status']) expect(line(key), key).toMatch(/Filled by plan\.? .*never changes/);
    for (const key of ['purpose', 'summary', 'criticality', 'tags', 'invariants']) expect(line(key), key).toMatch(/plan or the AI review.*may change/);
    // a flow is a step that a later run performs: every change of one is a proposal, in a draft too (D368, D372)
    expect(line('flows')).toBe('# flows: steps run on the page. Filled by plan or the AI review. A refresh only proposes a change.');
    for (const key of ['auth', 'viewports', 'checks', 'budgets']) expect(line(key), key).toMatch(/Yours/);
    expect(line('reviewed')).toMatch(/written by the CLI when an AI refresh changed the spec/);
    expect(line('notes')).toMatch(/yours/i);
  });

  // The two marker lines are not shown whole: test/docs.test.ts reads "smokejumper rewrites" as a command.
  it('is the text docs/specs.md shows: the lines between the markers, and the start of each marker', () => {
    const doc = readFileSync(new URL('../../../docs/specs.md', import.meta.url), 'utf8');
    expect(doc).toContain(`\`\`\`yaml\n${lines.slice(1, -1).join('\n')}\n\`\`\``);
    expect(doc).toContain(`\`${LEGEND_BEGIN.slice(0, LEGEND_BEGIN.indexOf('what each key')).trimEnd()}\``);
    expect(doc).toContain(`\`${LEGEND_END.slice(0, LEGEND_END.indexOf('smokejumper')).trimEnd()}\``);
  });

  it('is the same text on every call', () => {
    expect(legendText()).toBe(legendText());
  });
});

const COMPACT = yaml(`
# shop specs
home:
  route: /
  purpose: Home # the landing page
  status: draft
`);

describe('withLegend on a compact file', () => {
  it('puts the legend first, then one empty line, and keeps a header comment of the user under it', () => {
    const next = withLegend(COMPACT, 'yaml', YAML_FILE);
    expect(next).toBe(`${legendText()}\n\n${COMPACT}`);
    expect(next.split('\n')[0]).toBe(LEGEND_BEGIN);
    expect(next).toContain(`${LEGEND_END}\n\n# shop specs\nhome:`);
  });

  it('applied twice has one legend (the same text)', () => {
    const once = withLegend(COMPACT, 'yaml', YAML_FILE);
    expect(withLegend(once, 'yaml', YAML_FILE)).toBe(once);
    expect(once.split('\n').filter((l) => l === LEGEND_BEGIN)).toHaveLength(1);
  });

  it('replaces an old legend whose lines differ and touches nothing after its end marker', () => {
    const old = [LEGEND_BEGIN, '# an old line', '# another old line', LEGEND_END, '', '# my header', 'home:', '  route: /', '  purpose: P', ''].join('\n');
    expect(withLegend(old, 'yaml', YAML_FILE)).toBe(`${legendText()}\n\n# my header\nhome:\n  route: /\n  purpose: P\n`);
    const tight = [LEGEND_BEGIN, '# old', LEGEND_END, 'home:', '  route: /', '  purpose: P', ''].join('\n');
    expect(withLegend(tight, 'yaml', YAML_FILE)).toBe(`${legendText()}\nhome:\n  route: /\n  purpose: P\n`);
  });

  // files written by 0.3.0 to 0.4.0 hold this legend: it must stay the tool's block, never a comment of the user's
  it('replaces the legend of 0.4.0, which said a refresh may change flows, in a compact file and in a .md spec', () => {
    const old = legendText()
      .split('\n')
      .map((l) => (l.startsWith('# flows:') ? '# flows: steps run on the page. Filled by plan or the AI review. A refresh may change them.' : l))
      .join('\n');
    const compact = (legend: string) => `${legend}\n\n# mine\nhome:\n  route: /\n  purpose: P\n`;
    const md = (legend: string) => `---\n${legend}\n# mine\nroute: /\npurpose: P\n---\nbody\n`;

    expect(withLegend(compact(old), 'yaml', YAML_FILE)).toBe(compact(legendText()));
    expect(withLegend(md(old), 'md', MD_FILE)).toBe(md(legendText()));
  });

  it('keeps the blank lines before a legend that is the first comment, and the lines after it', () => {
    const old = ['', '', LEGEND_BEGIN, '# old', LEGEND_END, '', '', 'home:', '  route: /', '  purpose: P', ''].join('\n');
    expect(withLegend(old, 'yaml', YAML_FILE)).toBe(`\n\n${legendText()}\n\n\nhome:\n  route: /\n  purpose: P\n`);
  });

  it('a begin marker with no end marker removes no line', () => {
    const old = [LEGEND_BEGIN, '# my own words', 'home:', '  route: /', '  purpose: P', ''].join('\n');
    const next = withLegend(old, 'yaml', YAML_FILE);
    for (const line of old.split('\n')) expect(next.split('\n'), line).toContain(line);
    expect(next.startsWith(`${legendText()}\n\n${LEGEND_BEGIN}\n# my own words\nhome:`)).toBe(true);
  });

  it('a begin marker that is not the first comment line is not a legend: no line is removed', () => {
    const old = ['# mine', LEGEND_BEGIN, '# old', LEGEND_END, 'home:', '  route: /', '  purpose: P', ''].join('\n');
    const next = withLegend(old, 'yaml', YAML_FILE);
    expect(next).toBe(`${legendText()}\n\n${old}`);
  });

  it('an end marker further down is not searched past a line of YAML', () => {
    const old = [LEGEND_BEGIN, 'home:', '  route: /', `  # ${LEGEND_END}`, LEGEND_END, '  purpose: P', ''].join('\n');
    const next = withLegend(old, 'yaml', YAML_FILE);
    for (const line of old.split('\n')) expect(next.split('\n'), line).toContain(line);
  });

  it('a user who changed a line between the markers loses that change at the next write', () => {
    const edited = withLegend(COMPACT, 'yaml', YAML_FILE).replace('# route:', '# route (my words):');
    expect(withLegend(edited, 'yaml', YAML_FILE)).toBe(withLegend(COMPACT, 'yaml', YAML_FILE));
  });

  it('a file with a legend and no entry loads as no spec and no error (control for init)', () => {
    const r = parseSpecsYaml(`${legendText()}\n`, YAML_FILE, ROOT);
    expect(r.specs).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(withLegend('', 'yaml', YAML_FILE)).toBe(`${legendText()}\n`);
    expect(withLegend('# only a comment\n', 'yaml', YAML_FILE)).toBe(`${legendText()}\n\n# only a comment\n`);
  });

  it('a BOM and CRLF are read as the refresh reads them: the result is LF with no BOM and no legend twice', () => {
    const once = withLegend(COMPACT, 'yaml', YAML_FILE);
    const crlf = `\uFEFF${once.replace(/\n/g, '\r\n')}`;
    expect(withLegend(crlf, 'yaml', YAML_FILE)).toBe(once);
  });

  it('refuses a file that is not valid YAML', () => {
    expect(() => withLegend('home: [\n', 'yaml', YAML_FILE)).toThrow(SpecRefreshError);
  });
});

const MD = '---\nroute: /\npurpose: Home # landing\nstatus: draft\n---\n\n# Home\n\nSome text.\n---\nnot a front matter line\n';

describe('withLegend on a .md spec', () => {
  it('writes inside the front matter and keeps the body byte for byte', () => {
    const next = withLegend(MD, 'md', MD_FILE);
    expect(next).toBe(`---\n${legendText()}\nroute: /\npurpose: Home # landing\nstatus: draft\n---\n\n# Home\n\nSome text.\n---\nnot a front matter line\n`);
    expect(loadMd(next)).toEqual(loadMd(MD));
  });

  it('applied twice has one legend, and replaces an old one', () => {
    const once = withLegend(MD, 'md', MD_FILE);
    expect(withLegend(once, 'md', MD_FILE)).toBe(once);
    const old = MD.replace('---\nroute', `---\n${LEGEND_BEGIN}\n# old\n${LEGEND_END}\nroute`);
    expect(withLegend(old, 'md', MD_FILE)).toBe(once);
  });

  it('keeps a CRLF and a BOM, and the bytes after the closing line', () => {
    const crlf = `\uFEFF${MD.replace(/\n/g, '\r\n')}`;
    const next = withLegend(crlf, 'md', MD_FILE);
    expect(next.startsWith(`\uFEFF---\r\n${LEGEND_BEGIN}\r\n`)).toBe(true);
    expect(next.slice(next.indexOf('\r\n---\r\n', 6))).toBe(crlf.slice(crlf.indexOf('\r\n---\r\n', 6)));
    expect(next.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(withLegend(next, 'md', MD_FILE)).toBe(next);
  });

  it('a legend marker in the body is not the legend', () => {
    const text = `---\nroute: /\npurpose: P\n---\n${LEGEND_BEGIN}\nold\n${LEGEND_END}\n`;
    const next = withLegend(text, 'md', MD_FILE);
    expect(next.endsWith(`\n---\n${LEGEND_BEGIN}\nold\n${LEGEND_END}\n`)).toBe(true);
    expect(next.split('\n').filter((l) => l === LEGEND_BEGIN)).toHaveLength(2);
  });

  it('a file with no front matter throws a SpecError', () => {
    expect(() => withLegend('# no front matter\n', 'md', MD_FILE)).toThrow(/frontmatter/);
  });
});

describe('the exports of the package', () => {
  it('has the public names of the comments module and not the guard seam', () => {
    for (const name of ['MARKED_KEYS', 'markText', 'cleanMarkDetail', 'ownerOf', 'readMarks', 'writeMarks', 'LEGEND_BEGIN', 'LEGEND_END', 'legendText', 'withLegend']) {
      expect(Object.keys(index), name).toContain(name);
    }
    expect(Object.keys(index)).not.toContain('checkCommentChange');
  });

  it('MARKED_KEYS is the ten keys a tool may fill', () => {
    expect([...MARKED_KEYS]).toEqual(['route', 'url', 'purpose', 'summary', 'criticality', 'tags', 'sources', 'flows', 'invariants', 'status']);
  });
});

const sourceArb = fc.constantFrom('ai' as const, 'plan' as const, 'plan skeleton' as const, 'you' as const);
const markArb: fc.Arbitrary<FieldMark> = fc.record({ source: sourceArb, detail: fc.string({ unit: 'binary', maxLength: 120 }) }, { requiredKeys: ['source'] });
const PROP_TEXT = yaml(`
# shop
home:
  route: / # landing
  purpose: Home # words
  tags: [ a, b ] # labels
  invariants:
    # rules
    - one # first
    - two
  flows:
    - id: login
      steps:
        - open
  status: draft # st
  notes: Check it.
cart:
  route: /cart
  purpose: Cart
`);
const PROP_MD = '---\nroute: /\npurpose: Home # words\ntags: [ a, b ]\ninvariants:\n  # rules\n  - one\nstatus: draft\n---\n\nBody.\n';

describe('the legend and the marks change no parsed value', () => {
  propIt.prop([fc.record({ route: markArb, purpose: markArb, tags: markArb, invariants: markArb, flows: markArb, status: markArb }, { requiredKeys: [] })])(
    'a compact file parses to the same specs, and every mark reads back',
    (marks) => {
      const next = withLegend(writeMarks(PROP_TEXT, 'yaml', marks, YAML_FILE, 'home'), 'yaml', YAML_FILE);
      expect(loadYaml(next)).toEqual(loadYaml(PROP_TEXT));
      const read = readMarks(next, 'yaml', 'home');
      for (const [key, mark] of Object.entries(marks)) {
        const detail = cleanMarkDetail(mark.detail ?? '');
        expect(read[key as keyof typeof read], key).toEqual(detail === '' ? { source: mark.source } : { source: mark.source, detail });
      }
      expect(Object.keys(read).sort()).toEqual(Object.keys(marks).sort());
      expect(withLegend(writeMarks(next, 'yaml', marks, YAML_FILE, 'home'), 'yaml', YAML_FILE)).toBe(next);
      expect(readMarks(next, 'yaml', 'cart')).toEqual({});
    },
  );

  propIt.prop([fc.record({ purpose: markArb, tags: markArb, invariants: markArb }, { requiredKeys: [] })])('a .md spec parses to the same spec, and the body stays', (marks) => {
    const next = withLegend(writeMarks(PROP_MD, 'md', marks, MD_FILE), 'md', MD_FILE);
    expect(loadMd(next)).toEqual(loadMd(PROP_MD));
    expect(next.endsWith('\n---\n\nBody.\n')).toBe(true);
    expect(Object.keys(readMarks(next, 'md')).sort()).toEqual(Object.keys(marks).sort());
  });
});
