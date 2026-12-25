import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderHtml, renderMarkdown } from '../packages/report/src/index';
import { readScoring } from '../bench/config';
import type { Key } from '../bench/figures';
import { filesUnder, seal } from '../bench/seal';
import { hasSummary, sealShown, show, shownAnswers, shownBroken, shownProblems, withoutPacked, withoutSummary } from '../bench/shown';
import { shareElement } from '../packages/report/src/html/share-copy';
import { finding, report } from '../packages/report/test/helpers';
import { newFolder, put, SCORING } from './helpers/bench-scoring';
import { laidOut } from './helpers/bench-laid-out';

const FIVE = [1, 2, 3, 2, 1];
const written = () => {
  const base = { reviewer: {}, ingestedAt: '2027-01-01T00:00:00.000Z', findings: [] };
  const f = finding({ id: 'aaaaaaaaaaa1' });
  return { without: report([f], { review: base }), with: report([f], { review: { ...base, summary: [{ text: 'Fix the form.', findings: [f.id], review: [] }] } }) };
};

describe('withoutSummary', () => {
  it.each([['page', renderHtml], ['Markdown', (r: Parameters<typeof renderMarkdown>[0]) => renderMarkdown(r)]] as const)('gives the %s the tool writes when there is no summary', (_name, render) => {
    const r = written();
    expect(hasSummary(render(r.with))).toBe(true);
    expect(withoutSummary(render(r.with), 'x')).toBe(render(r.without));
    expect(withoutSummary(render(r.without), 'x')).toBe(render(r.without));
  });

  it('refuses a text with half a summary', () => {
    expect(() => withoutSummary('a <!-- smokejumper:summary:start --> b', 'alpha/report.html')).toThrow('alpha/report.html: a part of the summary is left');
  });
});

describe('withoutPacked', () => {
  it('takes the packed files out of a copy for sharing, as the tool writes them, and leaves the pictures', () => {
    const picture = shareElement('screenshots/a.png', 'image/png', 'AAAA');
    const page = `<p>a</p>${shareElement('report.json', 'application/json', 'H4sIAAA=', true)}${picture}${shareElement('requests/a.json', 'application/json', 'H4sIBBB=', true)}<p>b</p>`;
    expect(withoutPacked(page, 'x')).toBe(`<p>a</p>${picture}<p>b</p>`);
  });

  it.each(['<script data-sc-file="report.json" data-sc-gzip>x</script>', '<script type="text/plain" data-sc-file="report.json" data-sc-type="application/json">x</script>'])('refuses a page that packs a file in another way: %s', (packed) => {
    expect(() => withoutPacked(packed, 'alpha/report.html')).toThrow('alpha/report.html: a packed file is left in the page');
  });

  it('is done to the copy that the reviewers get', () => {
    const folder = laidOut({ packed: shareElement('report.json', 'application/json', 'H4sIAAA=', true) });
    const pages = filesUnder(join(folder, 'review')).filter((name) => name.endsWith('report.html'));
    expect(pages.filter((name) => read(folder, `review/${name}`).includes('H4sI'))).toEqual([]);
    expect(pages).toHaveLength(8);
  });
});

const read = (folder: string, name: string): string => readFileSync(join(folder, name), 'utf8');
/** Which letter the build after has on a site, from the key of the lead. */
const afterOf = (folder: string, site: string): string => Object.entries((JSON.parse(read(folder, 'lead/sealed/key.json')) as Key).letters[site]!).find(([, role]) => role === 'after')![0];

describe('layOut with a build that writes a summary', () => {
  it('takes it out of what the reviewers read, and keeps the reports with it under the seal of the lead', () => {
    const folder = laidOut({ summaryOf: 'b990' });
    const reports = filesUnder(join(folder, 'review')).filter((name) => /report\.html$|summary\.md$/.test(name));
    expect(reports).toHaveLength(16);
    expect(reports.filter((name) => /smokejumper:summary|THE SUMMARY/.test(read(folder, `review/${name}`)))).toEqual([]);
    const waiting = filesUnder(join(folder, 'lead/sealed/shown'));
    // both runs of the build that writes one, on each site; not those of the other
    expect(waiting).toEqual(['alpha', 'beta'].flatMap((site) => ['crawl', 'journeys'].flatMap((run) => ['report.html', 'summary.md'].map((file) => `${site}/${afterOf(folder, site)}/${run}/${file}`))));
    for (const name of waiting) expect(read(folder, `lead/sealed/shown/${name}`)).toContain('THE SUMMARY');
  });

  it('keeps nothing aside when no build writes one', () => {
    expect(existsSync(join(laidOut({}), 'lead/sealed/shown'))).toBe(false);
  });
});

describe('the second answers', () => {
  /** A sitting in which X has a summary, with the first labels written but not sealed. */
  function sitting() {
    const folder = newFolder();
    put(folder, 'scoring.json', SCORING);
    for (const site of ['alpha', 'beta']) put(folder, `lead/sealed/shown/${site}/X/crawl/summary.md`, 'with it');
    for (const who of ['A', 'B']) put(folder, `labels/${who}/alpha.json`, {});
    seal(join(folder, 'lead/sealed'), join(folder, 'lead/lead.sha256'));
    return { folder, scoring: readScoring(folder) };
  }
  const sealLabels = (folder: string, ...who: string[]): void => who.forEach((w) => void seal(join(folder, 'labels', w), join(folder, 'lead', `${w}.sha256`)));
  const answer = (folder: string, who: string): void => ['alpha', 'beta'].forEach((site) => void put(folder, `labels-shown/${who}/${site}.json`, { clarityShown: { X: FIVE } }));

  it('are asked for only after both reviewers have sealed the first', () => {
    const { folder, scoring } = sitting();
    sealLabels(folder, 'A');
    expect(() => show(scoring)).toThrow('the labels of both reviewers are sealed first: B: there is no seal B.sha256');
    expect(existsSync(join(folder, 'shown'))).toBe(false);
    sealLabels(folder, 'B');
    expect(show(scoring)).toBe(3);
    expect(read(folder, 'shown/alpha/X/crawl/summary.md')).toBe('with it');
    expect(read(folder, 'shown/BRIEF-shown.md')).not.toContain('{{');
    expect(() => show(scoring)).toThrow('shown exists: the reports are shown once');
  });

  it('are refused when a first label changed since', () => {
    const { folder, scoring } = sitting();
    sealLabels(folder, 'A', 'B');
    put(folder, 'labels/A/alpha.json', { changed: true });
    expect(() => show(scoring)).toThrow('A: alpha.json changed');
  });

  it('are complete when each letter with a summary has five numbers on each site', () => {
    const { folder, scoring } = sitting();
    expect(shownProblems(scoring, 'A')).toEqual(['the reports with their summary are not laid out yet: `show`']);
    sealLabels(folder, 'A', 'B');
    show(scoring);
    put(folder, 'labels-shown/A/alpha.json', { clarityShown: { X: [1, 2] } });
    expect(shownProblems(scoring, 'A')).toEqual(['shown: alpha: clarityShown X: five numbers from 0 to 3 are needed', 'shown: there is no file beta.json']);
    expect(() => sealShown(scoring, 'A')).toThrow('the second answers of A are not complete');
    answer(folder, 'A');
    // a file that the Finder leaves is no letter
    put(folder, 'lead/sealed/shown/alpha/.DS_Store', 'x');
    expect(shownProblems(scoring, 'A')).toEqual([]);
    expect(sealShown(scoring, 'A')).toBe(2);
  });

  it('keep the score back until they are sealed, and stand beside the first', () => {
    const { folder, scoring } = sitting();
    expect(shownBroken(scoring)[0]).toBe('the seal "shown" does not hold: there is no seal shown.sha256');
    sealLabels(folder, 'A', 'B');
    show(scoring);
    for (const who of ['A', 'B'] as const) {
      answer(folder, who);
      expect(shownBroken(scoring)).toContain(`the seal "shown-${who}" does not hold: there is no seal shown-${who}.sha256`);
      sealShown(scoring, who);
    }
    expect(shownBroken(scoring)).toEqual([]);
    expect(shownAnswers(scoring, 'A', 'alpha')).toEqual({ clarityShown: { X: FIVE } });
    writeFileSync(join(folder, 'shown/alpha/X/crawl/summary.md'), 'changed');
    expect(shownBroken(scoring)).toEqual(['the seal "shown" does not hold: alpha/X/crawl/summary.md changed']);
  });

  it('are not asked for when no report has a summary', () => {
    const folder = newFolder();
    put(folder, 'scoring.json', SCORING);
    const scoring = readScoring(folder);
    expect(shownBroken(scoring)).toEqual([]);
    expect(shownAnswers(scoring, 'A', 'alpha')).toEqual({});
    expect(() => show(scoring)).toThrow('there is nothing to show');
  });
});
