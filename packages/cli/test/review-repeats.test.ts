import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import type { Finding, Report, ReviewFinding } from '@smokejumper/core';
import { dropRepeats } from '../src/commands/review-repeats';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { gatingFinding, pg, project, report, review } from './review-shared';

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
  return { code: exit, stderr: out.stderr(), titles: stored?.findings.map((f) => f.title) };
}

describe('review --ingest drops a repeat and says which', () => {
  it('drops the same title of the same page in a second file, and counts', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding({ detail: 'The price "$12 / month" is behind a notice.' })] });
    expect(r.code).toBe(0);
    expect(r.titles).toEqual(['The notice covers the price']);
    expect(r.stderr).toBe(
      'dropped visual-answer-1.json findings[0] "The notice covers the price" (/pricing): repeats answer.json findings[0] "The notice covers the price" (same route, title and category)\n' +
        'attached 1 finding (2 in the files, 1 dropped as a repeat)\n',
    );
  });

  it('drops another wording of one fault: the same page, quoted text and kind of fault', async () => {
    const r = await ingest({
      'answer.json': [finding()],
      'visual-answer-1.json': [finding({ category: 'visual', title: 'Cookie notice hides the price', detail: 'The notice hides "$12 / month" on the phone.' })],
    });
    expect(r.titles).toEqual(['The notice covers the price']);
    expect(r.stderr).toContain('(same route, quoted text "$12 / month" and kind of fault)\n');
  });

  it.each<[string, Partial<ReviewFinding>]>([
    ['another route', { route: '/about' }],
    ['another quoted text under the same title', { detail: 'A notice lies over "$99 / year".' }],
    ['another width under the same title, with no quoted text in common', { viewport: 1440, detail: 'The notice is in the way.' }],
    ['another kind of fault of the same text', { title: 'The price has low contrast', detail: '"$12 / month" is faint.' }],
    ['another element with the same kind of fault and text', { title: 'The footer notice covers the header price' }],
  ])('keeps both for %s', async (_what, over) => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding(over)] });
    expect(r.code).toBe(0);
    expect(r.titles).toHaveLength(2);
    expect(r.stderr).not.toContain('dropped');
    expect(r.stderr).toContain('attached 2 findings\n');
  });

  it('numbers the later of two it keeps that have one title', async () => {
    const r = await ingest({ 'answer.json': [finding()], 'visual-answer-1.json': [finding({ detail: 'A notice lies over "$99 / year".' })] });
    expect(r.titles).toEqual(['The notice covers the price', 'The notice covers the price (2)']);
  });

  it('keeps two alike findings of one file: nothing of one reader is dropped', async () => {
    const r = await ingest({ 'answer.json': [finding(), finding()] });
    expect(r.titles).toEqual(['The notice covers the price', 'The notice covers the price (2)']);
    expect(r.stderr).toBe('attached 2 findings\n');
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
    for (const [i, file] of input.entries()) for (const f of kept[i] ?? []) expect(file.findings).toContain(f);
    for (const drop of dropped) {
      expect(drop.file).not.toBe(drop.of?.file);
      expect(drop.of?.finding.route).toBe(drop.finding.route);
      expect(input.indexOf(input.find((f) => f.name === drop.of?.file)!)).toBeLessThan(input.indexOf(input.find((f) => f.name === drop.file)!));
      expect(kept.flat()).toContain(drop.of?.finding);
    }
  });

  prop.prop([files])('drops nothing when every finding has a route of its own', (input) => {
    let n = 0;
    const apart = input.map((file) => ({ ...file, findings: file.findings.map((f) => ({ ...f, route: `/${(n += 1)}` })) }));
    expect(dropRepeats(apart, [], [375, 1440]).dropped).toEqual([]);
  });
});
