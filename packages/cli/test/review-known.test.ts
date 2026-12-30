import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { knownOfPack } from '../src/commands/review-known';
import { pg, project, report, review, TINY_PNG } from './review-shared';
import { packFiles } from './pack-files';

// A pack lists what the review of an earlier run of the same pages reported, so that it is not reported again.

const EARLIER = '20261201-080000-aaaa';

interface Said {
  route: string;
  title: string;
}
/** What a review calls gone. */
type Gone = Said[];

const runOf = (id: string, mode: 'crawl' | 'run', routes: string[], baseURL = 'http://localhost:3100'): Report => {
  const base = report(routes.map((route) => ({ ...pg(route, 1440), url: `${baseURL}${route}` })));
  return { ...base, run: { ...base.run, id, mode, baseURL } };
};

/** A run folder in `runsDir` that has been reviewed: packed and ingested with the command itself. */
async function reviewed(cwd: string, runsDir: string, rep: Report, said: Said[], gone: Gone = [], args: string[] = []): Promise<void> {
  const dir = join(runsDir, rep.run.id);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const page of rep.pages) await writeFile(join(dir, page.screenshot as string), TINY_PNG);
  expect(await review(cwd, [dir, ...args])).toMatchObject({ code: 0 });
  const answer = join(dir, 'review', 'answer.json');
  const findings = said.map(({ route, title }) => ({ route, category: 'wording', severity: 'low', confidence: 'high', title, detail: 'd', evidence: 'e' }));
  await writeFile(answer, JSON.stringify({ reviewer: {}, findings, ...(gone.length > 0 ? { gone } : {}) }));
  expect(await review(cwd, [dir, '--ingest', answer])).toMatchObject({ code: 0 });
}

/** The pack of `now` after the earlier runs were reviewed. */
async function packedAfter(now: Report, earlier: Array<[Report, Said[], Gone?]>) {
  const p = await project(now, now.run.id);
  for (const [rep, said, gone] of earlier) await reviewed(p.cwd, p.runsDir, rep, said, gone);
  expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
  const read = (name: string) => readFile(join(p.dir, 'review', name), 'utf8');
  const json = JSON.parse(await read('pack.json')) as { routes: Array<{ route: string; known?: unknown }> };
  return { md: await packFiles(p.dir), job: await read('visual-1.md'), known: json.routes.map((r) => [r.route, r.known]) };
}

const NOW = '20261206-090000-abcd';
const specRun = (routes: string[] = ['/pricing']) => runOf(NOW, 'run', routes);
const typo = { route: '/pricing', title: 'Pricing is misspelled' };

it('one fault that a pack lists twice keeps its higher severity', () => {
  const entry = (severity: string) => ({ route: '/item', url: 'http://localhost:3100/item', known: { findings: [{ category: 'wording', severity, title: 'The price is missing', run: EARLIER }] } });
  for (const pair of [['low', 'high'], ['high', 'low']]) expect(knownOfPack(pair.map(entry)).known.map((k) => k.severity), pair.join()).toEqual(['high']);
});

describe('the pack of a spec run lists what an earlier review of the same pages reported', () => {
  it('in pack.md, in the picture job and in pack.json', async () => {
    const { md, job, known } = await packedAfter(specRun(['/pricing', '/about']), [[runOf(EARLIER, 'crawl', ['/pricing']), [typo]]]);
    const lines = `- Already reported by the review of an earlier run, \`${EARLIER}\` (do not report these again; the report of this run lists them as not checked again):\n  - wording: \`Pricing is misspelled\``;
    expect(md).toContain(lines);
    expect(job).toContain(lines);
    expect(md.split('Pricing is misspelled')).toHaveLength(2);
    expect(md).toContain('counts for every route here: do not report it again for a route that does not list it.');
    expect(md).toContain('- `gone` (optional): `{ route, title }` of a known one that is no longer there');
    expect(job).not.toContain('`gone`');
    expect(known).toEqual([
      ['/about', undefined],
      ['/pricing', { findings: [{ category: 'wording', severity: 'low', title: 'Pricing is misspelled', run: EARLIER }] }],
    ]);
  });

  // the same pages are read again by a crawl too, and its report would name each of them a second time
  it('and so does the pack of a crawl', async () => {
    const { md, job, known } = await packedAfter(runOf(NOW, 'crawl', ['/pricing']), [[runOf(EARLIER, 'crawl', ['/pricing']), [typo]]]);
    for (const text of [md, job]) expect(text).toContain(`Already reported by the review of an earlier run, \`${EARLIER}\``);
    expect(known).toEqual([['/pricing', { findings: [{ category: 'wording', severity: 'low', title: 'Pricing is misspelled', run: EARLIER }] }]]);
  });

  it('says nothing of `gone` when nothing is known', async () => {
    const { md } = await packedAfter(specRun(), []);
    expect(md).not.toContain('`gone`');
    expect(md).not.toContain('counts for every route here');
  });

  it('leaves a pack that the ingest still reads', async () => {
    const p = await project(specRun(), NOW);
    await reviewed(p.cwd, p.runsDir, runOf(EARLIER, 'crawl', ['/pricing']), [typo]);
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    const answer = join(p.dir, 'review', 'answer.json');
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [] }));
    expect(await review(p.cwd, [p.dir, '--ingest', answer])).toMatchObject({ code: 0 });
    const stored = JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as Report;
    expect(stored.review?.coverage?.offered.map((o) => o.route)).toEqual(['/pricing']);
  });

  it('also when many runs that nobody reviewed came after that review', async () => {
    const now = specRun();
    const p = await project(now, now.run.id);
    await reviewed(p.cwd, p.runsDir, runOf(EARLIER, 'run', ['/pricing']), [typo]);
    for (let i = 0; i < 25; i++) {
      const rep = runOf(`20261202-0800${String(i).padStart(2, '0')}-bbbb`, 'run', ['/pricing']);
      await mkdir(join(p.runsDir, rep.run.id));
      await writeFile(join(p.runsDir, rep.run.id, 'report.json'), JSON.stringify(rep));
    }
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    expect(await packFiles(p.dir)).toContain('Pricing is misspelled');
  });

  it('finds the page again under the address that the earlier run was sent on to', async () => {
    const earlier = runOf(EARLIER, 'crawl', ['/plans']);
    const sentOn = { ...earlier, pages: earlier.pages.map((page) => ({ ...page, redirect: { to: '/pricing', expected: false } })) };
    const { known } = await packedAfter(specRun(['/pricing', '/about']), [[sentOn, [{ route: '/plans', title: 'Pricing is misspelled' }]]]);
    expect(known).toEqual([
      ['/about', undefined],
      ['/pricing', { findings: [{ category: 'wording', severity: 'low', title: 'Pricing is misspelled', run: EARLIER }] }],
    ]);
  });

  it('takes the review of the page itself before one that was only sent on to it', async () => {
    const earlier = runOf(EARLIER, 'crawl', ['/plans', '/pricing']);
    const sentOn = { ...earlier, pages: earlier.pages.map((page) => (page.route === '/plans' ? { ...page, redirect: { to: '/pricing', expected: false } } : page)) };
    const { known } = await packedAfter(specRun(['/pricing']), [[sentOn, [{ route: '/plans', title: 'Said of the other' }, typo]]]);
    expect(known).toEqual([['/pricing', { findings: [{ category: 'wording', severity: 'low', title: 'Pricing is misspelled', run: EARLIER }] }]]);
  });

  it('takes the newest earlier review of a page, also when it leaves nothing standing there', async () => {
    const { md } = await packedAfter(specRun(), [
      [runOf(EARLIER, 'crawl', ['/pricing']), [typo]],
      [runOf('20261203-080000-bbbb', 'crawl', ['/pricing']), [], [typo]],
    ]);
    expect(md).not.toContain('Already reported by the review of an earlier run');
  });

  it('keeps one that a later crawl neither found again nor called gone, under the run that found it', async () => {
    const { known } = await packedAfter(specRun(), [
      [runOf(EARLIER, 'crawl', ['/pricing']), [typo]],
      [runOf('20261203-080000-bbbb', 'crawl', ['/pricing']), []],
    ]);
    expect(known).toEqual([['/pricing', { findings: [{ category: 'wording', severity: 'low', title: 'Pricing is misspelled', run: EARLIER }] }]]);
  });

  it.each<[string, Report, Report]>([
    ['of another site', specRun(), runOf(EARLIER, 'crawl', ['/pricing'], 'http://localhost:4000')],
    ['of a run that started later', specRun(), runOf('20261209-080000-cccc', 'crawl', ['/pricing'])],
    ['of another page', specRun(), runOf(EARLIER, 'crawl', ['/about'])],
  ])('lists nothing %s', async (_what, now, earlier) => {
    const route = earlier.pages[0]?.route as string;
    const { md, known } = await packedAfter(now, [[earlier, [{ route, title: 'Pricing is misspelled' }]]]);
    expect(md).not.toContain('Pricing is misspelled');
    expect(known).toEqual([['/pricing', undefined]]);
  });

  // `/item?id=1` and `/item?id=2` are two pages: a fault of one, listed as known for the other, would be left out there
  const item = (id: string, mode: 'crawl' | 'run', query: string): Report => {
    const base = runOf(id, mode, ['/item']);
    return { ...base, pages: base.pages.map((page) => ({ ...page, url: `http://localhost:3100/item${query}` })) };
  };

  it.each<[string, string, boolean]>([
    ['lists nothing of the page with another query', '?id=2', false],
    ['lists what was reported on the page with the same query (positive control)', '?id=1', true],
  ])('%s', async (_what, earlierQuery, listed) => {
    const { md } = await packedAfter(item(NOW, 'run', '?id=1'), [[item(EARLIER, 'crawl', earlierQuery), [{ route: '/item', title: 'Price is wrong' }]]]);
    expect(md.includes('Price is wrong')).toBe(listed);
  });

  // two products can become one address once a part of it is masked: what one had must not count for the other
  it('lists nothing for a page whose address holds a mask', async () => {
    const masked = (id: string, mode: 'crawl' | 'run'): Report => {
      const base = runOf(id, mode, ['/shared']);
      return { ...base, pages: base.pages.map((page) => ({ ...page, url: 'http://localhost:3100/shared/REDACTED' })) };
    };
    const { md } = await packedAfter(masked(NOW, 'run'), [[masked(EARLIER, 'crawl'), [{ route: '/shared', title: 'Price is wrong' }]]]);
    expect(md).not.toContain('Price is wrong');
  });

  const signedIn = (rep: Report): Report => ({ ...rep, run: { ...rep.run, signedIn: true } });

  it('lists nothing of a run whose sign-in is not known for one that did not sign in', async () => {
    const unknown = runOf(EARLIER, 'crawl', ['/pricing']);
    const { signedIn: _none, ...run } = unknown.run;
    const now = specRun();
    const { md } = await packedAfter({ ...now, run: { ...now.run, signedIn: false } }, [[{ ...unknown, run }, [typo]]]);
    expect(md).not.toContain('Pricing is misspelled');
  });

  // what a signed-in page said must not go to a model with the pack of a run that did not sign in
  it.each<[string, Report, boolean]>([
    ['not for a run that did not sign in', specRun(), false],
    ['for a run that signed in too', signedIn(specRun()), true],
  ])('lists the findings of a signed-in run %s', async (_what, now, listed) => {
    const { md } = await packedAfter(now, [[signedIn(runOf(EARLIER, 'crawl', ['/pricing'])), [typo]]]);
    expect(md.includes('Pricing is misspelled')).toBe(listed);
  });

  it('prints at most 40 titles of a route and counts the rest, and keeps them all in pack.json', async () => {
    const said = Array.from({ length: 43 }, (_, i) => ({ route: '/pricing', title: `Problem number ${i + 1}` }));
    const { md, known } = await packedAfter(specRun(), [[runOf(EARLIER, 'crawl', ['/pricing']), said]]);
    expect(md).toContain('`Problem number 40`\n  - and 3 more');
    expect(md).not.toContain('`Problem number 41`');
    expect((known[0]?.[1] as { findings: Array<{ title: string }> }).findings.map((f) => f.title)).toEqual(said.map((s) => s.title));
  });

  it('holds at most 2000 in the whole pack, and says how many it leaves out', async () => {
    const routes = ['/pricing', '/about'];
    const p = await project(specRun(routes), NOW);
    await reviewed(p.cwd, p.runsDir, runOf(EARLIER, 'crawl', routes), []);
    const file = join(p.runsDir, EARLIER, 'report.json');
    const earlier = JSON.parse(await readFile(file, 'utf8')) as Report;
    const old = routes.flatMap((route) =>
      Array.from({ length: 1200 }, (_, i) => ({ route, url: `http://localhost:3100${route}`, category: 'wording', severity: 'low', title: `Old problem ${i + 1}`, run: '20261101-080000-eeee' })),
    );
    await writeFile(file, JSON.stringify({ ...earlier, review: { ...earlier.review, known: old } }));

    const r = await review(p.cwd, [p.dir]);

    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('warning: earlier reviews reported more than the 2000 findings a pack holds: 400 are left out of this pack and of the report it leads to\n');
    const pack = JSON.parse(await readFile(join(p.dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ known?: { findings: unknown[] } }> };
    expect(pack.routes.map((route) => route.known?.findings.length)).toEqual([1200, 800]);
    const md = await packFiles(p.dir);
    expect(md).toContain('  - and 1160 more');
    // the second page: 40 printed of the 800 that fit, and the 400 that did not are counted too
    expect(md.match(/ {2}- and 1160 more/g)).toHaveLength(2);
  });

  it('quotes a title as data', async () => {
    const { md } = await packedAfter(specRun(), [[runOf(EARLIER, 'crawl', ['/pricing']), [{ route: '/pricing', title: 'A `tick` in it' }]]]);
    expect(md).toContain("  - wording: `A 'tick' in it`");
  });
});

describe('what an economy review called gone', () => {
  const said = [{ route: '/pricing', title: 'The price is misspelled' }];
  const known = async (cwd: string, dir: string, level: string): Promise<string[]> => {
    expect(await review(cwd, [dir, '--level', level])).toMatchObject({ code: 0 });
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ known?: { findings: Array<{ title: string }> } }> };
    return pack.routes.flatMap((r) => (r.known?.findings ?? []).map((f) => f.title));
  };

  // a small model that did not see a fault is no proof that it was mended
  it('stays known at the thorough level, and is gone at the economy level', async () => {
    const now = runOf('20261205-080000-eeee', 'crawl', ['/pricing']);
    const p = await project(now, now.run.id);
    await reviewed(p.cwd, p.runsDir, runOf(EARLIER, 'crawl', ['/pricing']), said);
    await reviewed(p.cwd, p.runsDir, runOf('20261202-080000-bbbb', 'crawl', ['/pricing']), [], said, ['--level', 'economy']);
    // the next one no longer holds it, and still the thorough level does not lose it
    await reviewed(p.cwd, p.runsDir, runOf('20261203-080000-cccc', 'crawl', ['/pricing']), [{ route: '/pricing', title: 'A date is in the past' }], [], ['--level', 'economy']);
    expect(await known(p.cwd, p.dir, 'thorough')).toEqual(['A date is in the past', 'The price is misspelled']);
    expect(await known(p.cwd, p.dir, 'economy')).toEqual(['A date is in the past']);
  });
});
