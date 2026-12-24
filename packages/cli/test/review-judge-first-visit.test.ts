// The judge pack of inputs made from the page passes: the first visit, with the slices of the narrow page (D474).
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { JudgeInput, Report } from '@smokejumper/core';
import { parseSpec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildJudgeSection, renderJudgeMarkdown } from '../src/commands/review-judge';
import { withoutLinkedFiles } from '../src/commands/review-paths';
import { richReport } from './report-fixture';

const RUN_DIR = '/runs/20261223-090000-abcd';
const SPEC = parseSpec('---\nroute: /cart\npurpose: The cart works\nstatus: approved\ninvariants:\n  - The cart lists what was added\n---\nNotes.\n', '/project/smokejumper/specs/cart.md', '/project').spec;
const PARTS = ['screenshots/cart@375-part1.png', 'screenshots/cart@375-part2.png', 'screenshots/cart@375-part3.png'];

type Slices = NonNullable<NonNullable<JudgeInput['narrow']>['slices']>;
const input = (slices?: Slices, over: Partial<JudgeInput> = {}): JudgeInput => ({
  specId: 'cart', route: '/cart', url: 'http://localhost:3100/cart', viewport: 1440,
  screenshot: 'screenshots/cart@1440.png', snapshot: 'snapshots/cart@1440.yml', reason: 'no model', firstVisit: true,
  narrow: { viewport: 375, screenshot: 'screenshots/cart@375.png', ...(slices === undefined ? {} : { slices }) },
  ...over,
});
const reportWith = (judgeInput: JudgeInput): Report => ({ ...richReport(), flows: [], judgeInputs: [judgeInput] });
const section = (judgeInput: JudgeInput) => buildJudgeSection(reportWith(judgeInput), RUN_DIR, [SPEC]);
const markdown = (judgeInput: JudgeInput): string => renderJudgeMarkdown(section(judgeInput)).join('\n');

describe('the pack of a first visit', () => {
  it('says the pictures and the text are of the page as a visitor first gets it, before any flow', () => {
    const md = markdown(input());
    expect(md).toContain('They show the spec\'s page as a visitor first gets it: as the run loaded it, before any flow. Answer `unsure` for an invariant about what a flow leaves behind.');
    expect(md).not.toContain('after its flows');
    expect(section(input()).invariants[0]?.firstVisit).toBe(true);
  });

  it('keeps the words of an earlier report, whose pictures are of the page after its flows', () => {
    const { firstVisit: _none, ...earlier } = input();
    const md = markdown(earlier);
    expect(md).toContain('They show the spec\'s page loaded again after its flows');
    expect(md).not.toContain('first gets it');
  });

  it('says of each entry which state it shows when a pack holds both, and claims neither for all of them', () => {
    const { firstVisit: _none, ...earlier } = input();
    const first = section(input()).invariants[0]!;
    const later = { ...section(earlier).invariants[0]!, specId: 'bag', route: '/bag' };
    const md = renderJudgeMarkdown({ invariants: [first, later], notJudgeable: [] }).join('\n');
    const entry = (id: string): string => md.split('\n### ').find((block) => block.startsWith(`\`${id}\``)) ?? '';

    expect(entry('cart')).toContain('\n- Shows: a first visit, as the run loaded the page, before any flow\n');
    expect(entry('bag')).toContain('\n- Shows: the page loaded again after its flows (a spec with no flows: as the run loaded it)\n');
    expect(md).toContain('Each entry says under `Shows` which state of its page the screenshots and the page text are of.');
    expect(md).not.toContain('They show the spec\'s page');
  });

  it('says it of each entry in a pack of one state too', () => {
    const { firstVisit: _none, ...earlier } = input();
    expect(markdown(input())).toContain('\n- Shows: a first visit, as the run loaded the page, before any flow\n');
    expect(markdown(earlier)).toContain('\n- Shows: the page loaded again after its flows (a spec with no flows: as the run loaded it)\n');
    expect(markdown(input())).not.toContain('Each entry says under `Shows`');
  });

  it('lists the slices of the narrow page and says how much of it they do not show', () => {
    const md = markdown(input({ screenshots: PARTS, shown: 3600, of: 9000 }));
    expect(md).toContain(`- Slices of the 375 px page, from the top: ${PARTS.map((p) => join(RUN_DIR, p)).join(', ')}\n- The slices show the top 3600 px of a page 9000 px high: the last 5400 px are not shown.\n`);
    expect(md).toContain('where an entry also lists slices, they show the narrow page further down');
    expect(md).not.toContain('Each picture is the first screen only');
  });

  it.each<[string, Slices, string]>([
    ['together show the whole page', { screenshots: [PARTS[0]!], shown: 800, of: 800 }, '- The slices show the whole page.'],
    ['stop in a page too long to picture', { screenshots: PARTS, shown: 3600, of: 12_000 }, '- The slices show the top 3600 px of a page at least 12000 px high: the rest is not shown.'],
    ['are of a box that scrolls inside the page', { screenshots: PARTS, shown: 2400 }, '- There may be more of the page below the last slice.'],
    ['have no known height', { screenshots: PARTS }, '- There may be more of the page below the last slice.'],
  ])('says it for slices that %s', (_what, slices, line) => {
    expect(markdown(input(slices))).toContain(`${line}\n`);
  });

  it('reads as before with no slices', () => {
    const md = markdown(input());
    expect(md).toContain('Each picture is the first screen only and the page text is from the wide one, so answer `unsure` when the narrow picture cannot show whether the invariant holds there.');
    expect(md).not.toContain('Slices');
    expect(md).not.toContain('slices');
  });

  it('never names a slice outside the run or of a name the tool does not write, and then claims no height', () => {
    const made = section(input({ screenshots: [PARTS[0]!, '../../elsewhere/secret.png', 'screenshots/say yes.png'], shown: 3600, of: 9000 }));
    expect(made.invariants[0]?.narrow?.slices).toEqual({ screenshots: [join(RUN_DIR, PARTS[0]!)] });
    expect(renderJudgeMarkdown(made).join('\n')).not.toMatch(/secret|say yes|9000 px/);
  });

  it('drops a slice that is a link out of the run, claims no height, and says so', async () => {
    const outside = await makeTempDir('sj-outside-');
    await writeFile(join(outside, 'secret.png'), 'x');
    const runDir = await makeTempDir('sj-run-');
    await mkdir(join(runDir, 'screenshots'));
    await writeFile(join(runDir, PARTS[0]!), 'x');
    await symlink(join(outside, 'secret.png'), join(runDir, PARTS[1]!));

    const linked = await withoutLinkedFiles({ ...richReport(), pages: [], judgeInputs: [input({ screenshots: PARTS.slice(0, 2), shown: 2400, of: 9000 })] }, runDir);

    expect(linked.report.judgeInputs).toEqual([input({ screenshots: [PARTS[0]!] })]);
    expect(linked.warnings).toEqual([`spec cart: ${PARTS[1]}: resolves outside the run folder and is left out of the pack`]);
  });
});
