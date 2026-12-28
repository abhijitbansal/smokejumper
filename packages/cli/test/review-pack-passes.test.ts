/**
 * Which page passes a review pack reads: the light picture of a page checked in both schemes, the dark one of a page checked
 * in dark alone (D572), and nothing of a page that redirected as its spec expects (D571).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fingerprint, type Finding, type PageResult } from '@smokejumper/core';
import { checkNamedPath } from '../src/commands/review-paths';
import { buildReviewPack, renderPackMarkdown } from '../src/commands/review-pack';
import { fnd, reportOf, RUN_DIR } from './review-pack-shared';
import { pg, project, report, review, TINY_PNG } from './review-shared';

const packOf = (pages: PageResult[], findings: Finding[] = []) => buildReviewPack(reportOf(pages, findings), RUN_DIR, { maxPages: 25 });

const dark = (route: string, width: number, over: Partial<PageResult> = {}): PageResult =>
  pg(route, width, { colorScheme: 'dark', screenshot: `screenshots/pricing@${width}-dark.png`, snapshot: `snapshots/pricing@${width}-dark.yml`, ...over });

const DARK_NOTE = '- These pictures are in dark mode: the run did not check this page in light.';

describe('a page checked in light and in dark', () => {
  // the dark passes first: the pack must not depend on the order of the report
  const BOTH = [dark('/pricing', 375), pg('/pricing', 375), dark('/pricing', 1440), pg('/pricing', 1440)];

  it('is reviewed by its light pictures and page text, and says nothing of dark', () => {
    const pack = packOf(BOTH);
    expect(pack.routes[0]?.screenshots).toEqual({ 375: 'screenshots/pricing@375.png', 1440: 'screenshots/pricing@1440.png' });
    expect(pack.routes[0]?.snapshot).toBe('snapshots/pricing@1440.yml');
    expect(renderPackMarkdown(pack)).not.toContain('dark');
  });

  it('gives the picture jobs and the boxes the light passes too', async () => {
    const parts = (suffix: string): string[] => [1, 2].map((i) => `screenshots/pricing@375${suffix}-part${i}.png`);
    const run = report([dark('/pricing', 375, { screenshotParts: parts('-dark') }), pg('/pricing', 375, { screenshotParts: parts('') })]);
    const p = await project(run);
    for (const file of [...parts(''), ...parts('-dark')]) await writeFile(join(p.dir, file), TINY_PNG);
    expect((await review(p.cwd, [p.dir])).code).toBe(0);
    for (const name of ['pack.md', 'visual-1.md']) expect(await readFile(join(p.dir, 'review', name), 'utf8')).not.toContain('-dark');
  });
});

describe('a page checked in dark alone', () => {
  const DARK_ONLY = [dark('/pricing', 375), dark('/pricing', 1440)];

  it('is reviewed by its dark pictures, which the pack says they are', () => {
    const pack = packOf(DARK_ONLY);
    expect(pack.routes[0]?.screenshots).toEqual({ 375: 'screenshots/pricing@375-dark.png', 1440: 'screenshots/pricing@1440-dark.png' });
    expect(renderPackMarkdown(pack).split('\n').filter((line) => line === DARK_NOTE)).toHaveLength(1);
  });

  it('says it in the picture job too', async () => {
    const p = await project(report(DARK_ONLY));
    expect((await review(p.cwd, [p.dir])).code).toBe(0);
    expect(await readFile(join(p.dir, 'review', 'visual-1.md'), 'utf8')).toContain(DARK_NOTE);
  });

  it('knows a page that landed elsewhere by the fingerprint of dark', () => {
    const landed = fnd(1, '/pricing', { source: 'page', fingerprint: fingerprint('page', '/pricing', 'redirected-to-login', 'dark'), colorSchemes: ['dark'], viewports: [375, 1440] });
    const pack = packOf(DARK_ONLY.map(({ snapshot: _none, ...p }) => p), [landed]);
    expect(pack.notReviewable).toEqual([{ route: '/pricing', reason: 'landed on the login page or another origin' }]);
  });
});

describe('the files of a dark pass', () => {
  it.each([
    ['screenshot', 'screenshots/pricing@375-dark.png'],
    ['screenshot', 'screenshots/pricing@375-dark-part2.png'],
    ['screenshot', 'screenshots/pricing@375-dark-flows-full.png'],
    ['snapshot', 'snapshots/pricing@375-dark-flows.yml'],
    ['requestLog', 'requests/pricing@375-dark.json'],
  ] as const)('have names a pack may give: %s %s', (kind, file) => {
    expect(checkNamedPath(file, kind)).toEqual({ path: file });
  });
});

describe('a redirect', () => {
  const sent = (route: string, width: number): PageResult => {
    const { screenshot: _shot, snapshot: _text, ...page } = pg(route, width, { redirect: { to: '/login', expected: true } });
    return page;
  };

  it('that a spec expects is neither reviewed nor named as not reviewable', () => {
    const pack = packOf([pg('/', 375), sent('/account', 375)]);
    expect(pack.routes.map((r) => r.route)).toEqual(['/']);
    expect(pack.notReviewable).toEqual([]);
    expect(renderPackMarkdown(pack)).not.toContain('/account');
    // and it is no route that the cap left out
    expect(pack.leftOutRoutes).toEqual([]);
  });

  it('that a spec does not expect leaves the page not reviewable, as a landing elsewhere does', () => {
    const { snapshot: _none, ...page } = pg('/account', 375);
    const wrong = fnd(1, '/account', { source: 'page', fingerprint: fingerprint('page', '/account', 'wrong-redirect'), viewports: [375] });
    const pack = packOf([page], [wrong]);
    expect(pack.routes).toEqual([]);
    expect(pack.notReviewable).toEqual([{ route: '/account', reason: 'landed on the login page or another origin' }]);
  });
});
