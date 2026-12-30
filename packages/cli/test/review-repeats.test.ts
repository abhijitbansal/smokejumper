import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import type { Finding, Report, ReviewFinding } from '@smokejumper/core';
import { dropRepeats } from '../src/commands/review-repeats';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { gatingFinding, pg, project, report, review } from './review-shared';
import { packFiles } from './pack-files';
import { withoutMissing } from './attached-line';

// An ingest drops a repeat itself and says which. A wrong drop is worse than a repeat: in doubt both stay.

const finding = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({
  route: '/pricing',
  viewport: 375,
  category: 'layout',
  severity: 'medium',
  confidence: 'high',
  title: 'The notice covers the price',
  detail: 'A notice lies over "$12 / month".',
  evidence: 'screenshots/pricing@375.png',
  loss: 'A visitor cannot read the price.',
  ...over,
});

const code = (source: string, message: string, over: Partial<Finding> = {}): Finding => ({
  ...gatingFinding(),
  id: message,
  fingerprint: message,
  source: source as Finding['source'],
  route: '/pricing',
  url: 'http://localhost:3100/pricing',
  viewports: [375, 1440],
  gating: false,
  message,
  ...over,
});

const run = (findings: Finding[] = []): Report => report(['/pricing', '/about'].flatMap((route) => [pg(route, 375), pg(route, 1440)]), findings);

async function ingest(files: Record<string, ReviewFinding[] | Record<string, unknown>>, checks: Finding[] = [], extra: string[] = []) {
  const p = await project(run(checks));
  expect((await review(p.cwd, [p.dir])).code).toBe(0);
  const args: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const file = join(p.dir, 'review', name);
    await writeFile(file, JSON.stringify(Array.isArray(content) ? { reviewer: {}, findings: content } : content));
    args.push('--ingest', file);
  }
  // not `review` of review-shared: it takes out the line that counts what was attached
  const out = fakeIo(p.cwd);
  const exit = await runCli(['review', p.dir, ...args, ...extra], out.io);
  const stored = (JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as Report).review;
  return { code: exit, stderr: withoutMissing(out.stderr()), titles: stored?.findings.map((f) => f.title), findings: stored?.findings };
}

describe('review --ingest drops a repeat and says which', () => {
  it('drops the same title of the same page in a second file, and counts', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding({ detail: 'The price "$12 / month" is behind a notice.' })] });
    expect(r.code).toBe(0);
    expect(r.titles).toEqual(['The notice covers the price']);
    expect(r.stderr).toBe(
      'dropped visual-answer-1.json findings[0] "The notice covers the price" (/pricing): repeats answer.json findings[0] "The notice covers the price" (same route, title and category); the kept one takes its detail\n' +
        'attached 1 finding (1 medium; 2 in the files, 1 dropped as a repeat)\n',
    );
  });

  it('drops another wording of one fault: the same page, quoted text and kind of fault', async () => {
    const r = await ingest({
      'answer.json': [finding()],
      'visual-answer-1.json': [finding({ category: 'visual', title: 'Cookie notice hides the price', detail: 'The notice hides "$12 / month" on the phone.' })],
    });
    expect(r.titles).toEqual(['The notice covers the price']);
    expect(r.stderr).toContain('(same route, quoted text "$12 / month" and kind of fault); the kept one takes its detail\n');
    // the later title says more than the kept one (the notice is the cookie notice), so it is kept with the detail
    expect(r.findings?.[0]?.detail).toBe('A notice lies over "$12 / month". Also reported: Cookie notice hides the price. The notice hides "$12 / month" on the phone.');
  });

  it('joins the same fault of another route, and says so with the count of what is left', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding({ route: '/about', severity: 'high' })] });
    expect(r.code).toBe(0);
    expect(r.findings?.map((f) => [f.route, f.alsoOn, f.severity])).toEqual([['/about', ['/pricing'], 'high']]);
    expect(r.stderr).toBe(
      'joined 2 findings into "The notice covers the price" (/about): also on /pricing\n' + 'attached 1 finding (1 high; 2 in the files, 1 joined into another)\n',
    );
  });

  it('says the join also with --quiet', async () => {
    const r = await ingest({ 'answer.json': [finding(), finding({ route: '/about' })] }, [], ['--quiet']);
    expect(r.stderr).toBe('joined 2 findings into "The notice covers the price" (/about): also on /pricing\n');
  });

  it('asks in pack.md and in a picture job for one finding of a fault that several pages share', async () => {
    const p = await project(run());
    expect((await review(p.cwd, [p.dir])).code).toBe(0);
    const read = (name: string) => readFile(join(p.dir, 'review', name), 'utf8');
    expect(await packFiles(p.dir)).toContain(
      '- A fault of the page frame (header, footer, menu, notice) or of a template that several routes share is one finding: write one of them as `route` and the others in `alsoOn`, a list of routes. Do not file it once per route or width.',
    );
    expect(await read('visual-1.md')).toContain('A fault that both pages of this job have is one finding: write one as `route` and the other in `alsoOn` (a list of routes).');
  });

  it('counts the findings by severity, the worst first', async () => {
    const r = await ingest({ 'answer.json': [finding({ severity: 'low' }), finding({ route: '/about', title: 'A second fault', severity: 'high' }), finding({ title: 'A third fault', category: 'ux', severity: 'low' })] });
    expect(r.stderr).toBe('attached 3 findings (1 high, 2 low)\n');
  });

  it.each<[string, Partial<ReviewFinding>]>([
    ['another quoted text under the same title', { detail: 'A notice lies over "$99 / year".' }],
    ['another width under the same title, with no quoted text in common', { viewport: 1440, detail: 'The notice is in the way.' }],
    ['another kind of fault of the same text', { title: 'The price has low contrast', detail: '"$12 / month" is faint.' }],
    ['another element with the same kind of fault and text', { title: 'The footer notice covers the header price' }],
  ])('keeps both for %s', async (_what, over) => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding(over)] });
    expect(r.code).toBe(0);
    expect(r.titles).toHaveLength(2);
    expect(r.stderr).not.toContain('dropped');
    expect(r.stderr).toContain('attached 2 findings (2 medium)\n');
  });

  it('numbers the later of two it keeps that have one title', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding({ detail: 'A notice lies over "$99 / year".' })] });
    expect(r.titles).toEqual(['The notice covers the price', 'The notice covers the price (2)']);
  });

  it('keeps two alike findings of one file: nothing of one reader is dropped', async () => {
    const r = await ingest({ 'answer.json': [finding(), finding()] });
    expect(r.titles).toEqual(['The notice covers the price', 'The notice covers the price (2)']);
    expect(r.stderr).toBe('attached 2 findings (2 medium)\n');
  });

  it('says what it dropped also with --quiet', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding()] }, [], ['--quiet']);
    expect(r.stderr).toContain('dropped visual-answer-1.json findings[0]');
    expect(r.stderr).not.toContain('attached');
  });

  const covered = () => code('layout', 'div.notice covers "$12 / month", "Buy" at 375px', { details: { ruleId: 'covered' } });

  it('drops what the layout check already reported: the covered text', async () => {
    const r = await ingest({ 'answer.json': [finding()] }, [covered()]);
    expect(r.code).toBe(0);
    expect(r.titles).toEqual([]);
    expect(r.stderr).toBe(
      'dropped answer.json findings[0] "The notice covers the price" (/pricing): repeats the code check layout: `div.notice covers "$12 / month", "Buy" at 375px`\n' +
        'attached 0 findings (1 in the files, 1 dropped as a repeat)\n',
    );
  });

  it.each<[string, Partial<ReviewFinding>, Partial<Finding>]>([
    ['the quoted text is what covers', { detail: '"$12 / month" covers the plan name.' }, {}],
    ['one of the quoted texts is not one the check names', { detail: 'A notice lies over "$12 / month" and "Start now".' }, {}],
    ['the check did not see it at the width of the finding', { viewport: 1440 }, { viewports: [375] }],
    ['the finding is of both widths and the check of one', { viewport: undefined }, { viewports: [375] }],
    ['the check is suppressed', {}, { status: 'suppressed' }],
    ['the check is of another route', {}, { route: '/about' }],
  ])('keeps a finding the code check does not clearly hold: %s', async (_what, over, ofCheck) => {
    const r = await ingest({ 'answer.json': [finding(over)] }, [{ ...covered(), ...ofCheck }]);
    expect(r.titles).toHaveLength(1);
    expect(r.stderr).not.toContain('dropped');
  });

  const sideways = () => code('overflow', 'Page scrolls sideways at 375px: table.plans extends past the right edge by 40px');

  it('drops a page that scrolls sideways when the overflow check has it', async () => {
    const r = await ingest({ 'answer.json': [finding({ title: 'The page scrolls sideways', detail: 'The table is wider than the screen.' })] }, [sideways()]);
    expect(r.titles).toEqual([]);
    expect(r.stderr).toContain('repeats the code check overflow: `Page scrolls sideways at 375px');
  });

  it('keeps a box that scrolls sideways: it is not the page', async () => {
    const r = await ingest({ 'answer.json': [finding({ title: 'The code sample scrolls sideways', detail: 'Its lines are long.' })] }, [sideways()]);
    expect(r.titles).toHaveLength(1);
  });

  const failedImage = () => code('failed-requests', 'GET /img/team-photo.jpg returned 404 (image)');

  it('drops a missing picture whose file the failed request names', async () => {
    const r = await ingest({ 'answer.json': [finding({ title: 'The team picture is missing', detail: 'An empty frame where team-photo.jpg belongs.' })] }, [failedImage()]);
    expect(r.titles).toEqual([]);
    expect(r.stderr).toContain('repeats the code check failed-requests: `GET /img/team-photo.jpg returned 404 (image)`');
  });

  it('keeps a missing picture whose file the finding does not name', async () => {
    const r = await ingest({ 'answer.json': [finding({ title: 'The team picture is missing', detail: 'An empty frame.' })] }, [failedImage()]);
    expect(r.titles).toHaveLength(1);
  });

  it('warns of a page said to have something with no finding on it, and attaches', async () => {
    const answers = [
      { route: '/about', question: 1, found: true },
      { route: '/about', question: 4, found: true },
      { route: '/pricing', question: 1, found: true },
      { route: '/pricing', question: 2, found: false },
    ];
    const r = await ingest({ 'visual-answer-1.json': { reviewer: {}, findings: [finding()], answers } });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: visual-answer-1.json: questions 1, 4 of /about say something was found, and no finding names that page\n');
    expect(r.stderr).not.toContain('of /pricing say');
  });

  it('gives no such warning when a finding names the page in its detail', async () => {
    const answers = [{ route: '/about', question: 8, found: true }];
    const r = await ingest({ 'visual-answer-1.json': { reviewer: {}, findings: [finding({ detail: 'Also on /about: the same notice.' })], answers } });
    expect(r.stderr).not.toContain('warning:');
  });
});

// A drop needs proof that it is the same fault. Each input of a wrong drop must keep the finding; beside it, the report that
// does hold that proof is still dropped.
describe('a finding is dropped only with proof that it is the same fault', () => {
  const overChecked = (message: string, source: string, over: Partial<ReviewFinding>) => dropRepeats([{ name: 'a.json', findings: [finding(over)] }], [code(source, message)], [375, 1440]).dropped.length;

  const gone = (title: string, detail: string, evidence = 'screenshots/pricing@375.png'): Partial<ReviewFinding> => ({ title, detail, evidence });

  it.each<[string, string, Partial<ReviewFinding>]>([
    ['the file name is inside the name of a slice', '/img/1.png', gone('The logo is missing', 'The header shows an empty box.', 'screenshots/p@375-part1.png')],
    ['the slice is named without its folder', '/img/1.png', gone('The logo is missing', 'An empty box, see p@375-part1.png.', 'the picture')],
    ['the file name ends the name of another file', '/img/photo.jpg', gone('The hero picture is missing', 'team-photo.jpg shows an empty frame.')],
    ['the file name starts the name of another file', '/img/photo.jpg', gone('The hero picture is missing', 'photo.jpg.webp shows an empty frame.')],
    ['the path is of another folder', '/img/team-photo.jpg', gone('The team picture is missing', 'An empty frame where /old/team-photo.jpg belongs.')],
    ['a second picture is named too', '/img/team-photo.jpg', gone('The team picture is missing', 'team-photo.jpg and office.jpg show empty frames.')],
  ])('keeps a missing picture when %s', (_what, address, over) => {
    expect(overChecked(`GET ${address} returned 404 (image)`, 'failed-requests', over)).toBe(0);
  });

  it.each<[string, string]>([
    ['its name', 'An empty frame where team-photo.jpg belongs.'],
    ['its path', 'An empty frame: /img/team-photo.jpg does not load.'],
    ['its address', 'http://localhost:3100/img/team-photo.jpg?v=2 does not load.'],
  ])('drops a missing picture that names the failed file by %s', (_what, detail) => {
    expect(overChecked('GET /img/team-photo.jpg returned 404 (image)', 'failed-requests', gone('The team picture is missing', detail))).toBe(1);
  });

  const overlay = (title: string, detail: string): Partial<ReviewFinding> => ({ title, detail });

  it.each<[string, string, Partial<ReviewFinding>]>([
    ['another box is said to cover the text', 'div.chat covers "Buy" at 375px', overlay('The cookie notice covers the button', 'The cookie notice covers "Buy".')],
    ['one sentence names a second cover', 'div.notice covers "Buy" at 375px', overlay('The notice covers the button', 'The notice covers "Buy" and the chat bubble covers it too.')],
    ['another box of the same sort is named', 'div.cookie-banner covers "Buy" at 375px', overlay('The chat banner covers the button', 'The chat banner covers "Buy".')],
    ['no cover is named', 'div.chat covers "Buy" at 375px', overlay('The button is covered', '"Buy" is hidden.')],
    ['another box is said to be in front', 'div.chat covers "Buy" at 375px', overlay('The button is hidden behind the cookie notice', '"Buy" cannot be pressed.')],
    ['the selector names no element', 'div:nth-of-type(2) covers "Buy" at 375px', overlay('The notice covers the button', 'The notice covers "Buy".')],
  ])('keeps a covered text when %s', (_what, message, over) => {
    expect(overChecked(message, 'layout', over)).toBe(0);
  });

  it.each<[string, string, Partial<ReviewFinding>]>([
    ['as the one that covers', 'div.chat covers "Buy" at 375px', overlay('The chat bubble covers the button', 'The chat bubble covers "Buy".')],
    ['after "by"', 'main > div.cookie-banner covers "Buy" at 375px', overlay('The button is covered by the cookie banner', '"Buy" cannot be pressed.')],
  ])('drops a covered text that names the element of the check %s', (_what, message, over) => {
    expect(overChecked(message, 'layout', over)).toBe(1);
  });

  const scrolls = 'Page scrolls sideways at 375px: footer.links extends past the right edge (to 400px)';

  it.each<[string]>([
    ['The price table on this page scrolls sideways'],
    ['The table on the page scrolls sideways'],
    ['The page scrolls sideways because of the price table'],
    ['A panel of the page scrolls sideways'],
  ])('keeps "%s"', (title) => {
    expect(overChecked(scrolls, 'overflow', { title, detail: 'The last column has no hint.' })).toBe(0);
  });

  it.each<[string]>([['The page scrolls sideways'], ['Page scrolls sideways at 375 px'], ['The whole page scrolls sideways on the phone'], ['The pricing page scrolls horizontally.']])('drops "%s"', (title) => {
    expect(overChecked(scrolls, 'overflow', { title, detail: 'Its right part is off the screen.' })).toBe(1);
  });

  const pair = (first: Partial<ReviewFinding>, second: Partial<ReviewFinding>): number =>
    dropRepeats([{ name: 'a.json', findings: [finding(first)] }, { name: 'b.json', findings: [finding(second)] }], [], [375, 1440]).dropped.length;

  it.each<[string, string, string]>([
    ['two elements and no quoted text', 'The Save button sits 20 px low.', 'The Cancel button of the billing card is off its row.'],
    ['one quoted text of two in common', 'In "Pro" the text "Billed yearly" is cut.', 'In "Pro" the text "Cancel plan" is cut.'],
    ['a quoted text on one side only', 'The text "Billed yearly" is cut.', 'The second line is cut.'],
  ])('keeps two of one title: %s', (_what, first, second) => {
    const title = 'Label is cut off';
    expect(pair({ title, detail: first, evidence: 'screen' }, { title, detail: second, evidence: 'screen' })).toBe(0);
  });

  it.each<[string, string, string]>([
    ['the same detail and no quoted text', 'The second line is cut.', 'The second line is cut!'],
    ['the quoted texts of the second within those of the first', 'In "Pro" the text "Billed yearly" is cut.', 'The text "Billed yearly" is cut.'],
  ])('drops the second of one title with %s', (_what, first, second) => {
    const title = 'Label is cut off';
    expect(pair({ title, detail: first, evidence: 'screen' }, { title, detail: second, evidence: 'screen' })).toBe(1);
  });
});

describe('the finding that is kept takes what the dropped one says more of', () => {
  const merged = (first: Partial<ReviewFinding>, second: Partial<ReviewFinding>) => {
    const { kept, dropped } = dropRepeats([{ name: 'a.json', findings: [finding(first)] }, { name: 'b.json', findings: [finding(second)] }], [], [375, 1440]);
    expect(dropped).toHaveLength(1);
    return { kept: kept.flat()[0] as ReviewFinding, reason: dropped[0]?.reason };
  };

  it('the higher severity, the wider width and a missing loss, and the line says so', () => {
    const r = merged({ severity: 'low', loss: undefined }, { severity: 'high', viewport: undefined });
    expect(r.kept).toMatchObject({ severity: 'high', loss: 'A visitor cannot read the price.' });
    expect(r.kept.viewport).toBeUndefined();
    expect(r.reason).toBe('repeats a.json findings[0] "The notice covers the price" (same route, title and category); the kept one takes severity high, all widths and its loss');
  });

  it('all widths when the two were seen at one each', () => {
    const r = merged({ viewport: 375 }, { viewport: 1440 });
    expect(r.kept.viewport).toBeUndefined();
    expect(r.reason).toContain('; the kept one takes all widths');
  });

  it('nothing from one that says less, and its own loss stays', () => {
    const r = merged({ severity: 'high', viewport: undefined }, { severity: 'low', loss: 'Another loss.' });
    expect(r.kept).toEqual(finding({ severity: 'high', viewport: undefined }));
    expect(r.reason).not.toContain('takes');
  });

  it('is in report.json of an ingest, with the line on stderr', async () => {
    const r = await ingest({ 'answer.json': [finding({ severity: 'low' })], 'visual-answer-1.json': [finding({ severity: 'high', viewport: undefined })] });
    expect(r.stderr).toContain('(same route, title and category); the kept one takes severity high and all widths\n');
    expect(r.findings).toEqual([expect.objectContaining({ severity: 'high' })]);
  });
});

describe('dropRepeats', () => {
  const text = fc.constantFrom('The notice covers the price', 'Cookie notice hides the price', 'The price is cut off', 'Missing label', 'The page scrolls sideways');
  const any = fc.record({
    route: fc.constantFrom('/a', '/b'),
    viewport: fc.constantFrom(375, 1440, undefined),
    category: fc.constantFrom('layout', 'visual', 'wording'),
    severity: fc.constant('low'),
    confidence: fc.constant('low'),
    title: text,
    detail: fc.constantFrom('Over "Pro" here.', 'Over "Team" here.', 'No quoted text.'),
    evidence: fc.constant('screen'),
  }) as unknown as fc.Arbitrary<ReviewFinding>;
  const files = fc.array(fc.array(any, { maxLength: 6 }), { minLength: 1, maxLength: 3 }).map((lists) => lists.map((findings, i) => ({ name: `f${i}.json`, findings })));

  prop.prop([files])('loses nothing it does not name, and names only a repeat of the same route in an earlier file', (input) => {
    const { kept, dropped } = dropRepeats(input, [], [375, 1440]);
    const count = (lists: ReadonlyArray<readonly ReviewFinding[]>): number => lists.reduce((sum, list) => sum + list.length, 0);
    expect(count(kept) + dropped.length).toBe(count(input.map((f) => f.findings)));
    // a kept finding is one of its own file; only these may have been taken from a repeat of it, and its detail only grows
    const own = ({ severity: _s, viewport: _v, loss: _l, detail: _d, ...rest }: ReviewFinding) => rest;
    for (const [i, file] of input.entries()) {
      for (const f of kept[i] ?? []) expect(file.findings.some((o) => f.detail.startsWith(o.detail) && JSON.stringify(own(o)) === JSON.stringify(own(f)))).toBe(true);
    }
    for (const drop of dropped) {
      expect(drop.file).not.toBe(drop.of?.file);
      expect(drop.of?.finding.route).toBe(drop.finding.route);
      expect(input.indexOf(input.find((f) => f.name === drop.of?.file)!)).toBeLessThan(input.indexOf(input.find((f) => f.name === drop.file)!));
      expect(kept.flat().map(own)).toContainEqual(own(drop.of!.finding));
      // nothing is lost: what the dropped one said of the fault stands in a kept finding of its page
      expect(kept.flat().some((f) => f.route === drop.finding.route && f.detail.includes(drop.finding.detail))).toBe(true);
    }
  });

  prop.prop([files])('drops nothing when every finding has a route of its own', (input) => {
    let n = 0;
    const apart = input.map((file) => ({ ...file, findings: file.findings.map((f) => ({ ...f, route: `/${(n += 1)}` })) }));
    expect(dropRepeats(apart, [], [375, 1440]).dropped).toEqual([]);
  });
});
