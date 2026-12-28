import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { buildReviewPack, renderPackMarkdown } from '../src/commands/review-pack';
import { pg, report, project, review } from './review-shared';
import { fnd, reportOf, RUN_DIR } from './review-pack-shared';

/** A contrast finding as the a11y check records it: the rule is in `details.ruleId`, the element in the message. */
const contrast = (i: number, over: Partial<Finding> = {}): Finding =>
  fnd(i, '/pricing', { source: 'a11y', severity: 'high', selector: `p.n${i}`, message: `Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n${i}`, details: { ruleId: 'color-contrast' }, ...over });

const contrastFindings = (n: number): Finding[] => Array.from({ length: n }, (_, i) => contrast(i));

const packOf = (findings: Finding[]) => buildReviewPack(reportOf([pg('/pricing', 375), pg('/pricing', 1440)], findings), RUN_DIR, { maxPages: 25 });

const reported = (markdown: string): string[] => markdown.split('\n').filter((line) => line.startsWith('  - ['));

describe('two messages that are alike only once shortened', () => {
  const tail = 'section.plan-cards-of-the-pricing-page > span.price-of-the-plan';
  const at = (column: string) => `Content reaches past it at body > div.the-${column}-hand-column-of-the-layout > ${tail}`;

  it('are both said, and in full enough to tell them apart', () => {
    const pack = packOf(['left', 'right'].map((column, i) => contrast(i, { message: at(column) })));
    const [line] = reported(renderPackMarkdown(pack));
    expect(line).toContain('2 findings');
    expect(line).toContain('the-left-hand-column');
    expect(line).toContain('the-right-hand-column');
  });
});

describe('the "already reported" list of a pack (D441)', () => {
  it('has one line for a check and rule of a route, with the count, two messages and what differs in the rest (D592)', () => {
    const pack = packOf(contrastFindings(3));
    expect(reported(renderPackMarkdown(pack))).toEqual([
      "  - [high] a11y `color-contrast`: 3 findings, for example `Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n0` and `Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n1`; also `p.n2`",
    ]);
    expect(pack.routes[0]?.codeFindings).toEqual([
      {
        severity: 'high',
        source: 'a11y',
        rule: 'color-contrast',
        count: 3,
        message: 'Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n0',
        also: 'Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n1',
        others: ['p.n2'],
      },
    ]);
  });

  it('names what differs in eight more and counts the others', () => {
    const [line] = reported(renderPackMarkdown(packOf(contrastFindings(13))));
    expect(line).toContain('at p.n1`; also `p.n2`, `p.n3`, `p.n4`, `p.n5`, `p.n6`, `p.n7`, `p.n8`, `p.n9` and 3 more');
  });

  it('takes the words two messages share at both ends off the names', () => {
    const failed = ['a', 'b', 'c', 'd'].map((name, i) => fnd(i, '/pricing', { source: 'console', severity: 'medium', message: `Cross-origin image https://cdn.example/${name}.png failed`, details: {} }));
    expect(reported(renderPackMarkdown(packOf(failed)))[0]).toContain('; also `https://cdn.example/c.png`, `https://cdn.example/d.png`');
  });

  it('names the element alone where the measured contrast differs too, and says no element twice', () => {
    const measured = [['a.one', '4.21'], ['a.two', '4.21'], ['a.one', '2.2'], ['a.three', '3.8'], ['a.three', '3.9']] as const;
    const findings = measured.map(([at, ratio], i) => contrast(i, { message: `Too little contrast at ${at} (${ratio}:1, needs 4.5:1)` }));
    expect(reported(renderPackMarkdown(packOf(findings)))).toEqual([
      '  - [high] a11y `color-contrast`: 5 findings, for example `Too little contrast at a.one (4.21:1, needs 4.5:1)` and `Too little contrast at a.two (4.21:1, needs 4.5:1)`; also `a.three`',
    ]);
  });

  const measuredAt = (selectors: readonly string[]) => selectors.map((at, i) => contrast(i, { message: `Too little contrast at ${at} (${i + 2}.2:1, needs 4.5:1)` }));

  it('names a further element with its whole selector, not with the part it does not share', () => {
    const [line] = reported(renderPackMarkdown(packOf(measuredAt(['header > a.link', 'nav > a.link', 'footer > a.link', 'footer > p > a.link']))));
    expect(line).toContain('; also `footer > a.link`, `footer > p > a.link`');
  });

  it('counts the elements that would read the same once their selectors are shortened', () => {
    const plan = (n: number) => `section.pricing-area-of-the-page > div.plan-card-number-${n}-of-the-list > p.price-line > span.amount`;
    const [line] = reported(renderPackMarkdown(packOf(measuredAt([1, 2, 3, 4].map(plan)))));
    expect(line).toMatch(/plan-card-number-1.*plan-card-number-2.*; and 2 more$/);
  });

  it('keeps one line each for two rules of a check and for the same rule of two checks', () => {
    const findings = [contrast(1), contrast(2, { details: { ruleId: 'image-alt' }, message: 'no alt' }), contrast(3, { source: 'perf', message: 'a perf one' })];
    expect(reported(renderPackMarkdown(packOf(findings)))).toEqual([
      "  - [high] a11y: `Elements must meet minimum color contrast ratio thresholds (color-contrast) at p.n1`",
      '  - [high] a11y: `no alt`',
      '  - [high] perf: `a perf one`',
    ]);
  });

  it('groups by details.kind when a check names no rule, and says the worst severity of the group', () => {
    const clip = (i: number, severity: Finding['severity']) => fnd(i, '/pricing', { source: 'overflow', severity, message: `clipped ${i}`, details: { kind: 'clip' } });
    const scroll = fnd(3, '/pricing', { source: 'overflow', severity: 'medium', message: 'scrolls sideways', details: { kind: 'page-scroll' } });
    expect(reported(renderPackMarkdown(packOf([clip(1, 'low'), clip(2, 'high'), scroll])))).toEqual([
      '  - [high] overflow `clip`: 2 findings, for example `clipped 1` and `clipped 2`',
      '  - [medium] overflow: `scrolls sideways`',
    ]);
  });

  it('gives one example when every message of the group is the same', () => {
    const same = [1, 2].map((i) => fnd(i, '/pricing', { source: 'console', severity: 'low', message: 'boom', details: {} }));
    expect(reported(renderPackMarkdown(packOf(same)))).toEqual(['  - [low] console: 2 findings, for example `boom`']);
  });

  it('stays under 30,000 characters for 300 contrast findings on one route', () => {
    const markdown = renderPackMarkdown(packOf(contrastFindings(300)));
    expect(markdown).toContain('300 findings');
    expect(markdown.length).toBeLessThan(30_000);
  });
});

/** The page text as a run cuts it (D232): 200,000 characters, then the mark. */
const CUT_TEXT = `${'x'.repeat(200_000)}\n[truncated]`;
const onePage = (): Report => report([pg('/pricing', 1440)]);

describe('a cut page text (D441)', () => {
  it('is announced beside its path', async () => {
    const { cwd, dir } = await project(onePage());
    await writeFile(join(dir, 'snapshots/pricing@1440.yml'), CUT_TEXT);
    const run = await review(cwd, []);
    expect(run.code).toBe(0);
    const markdown = await readFile(join(dir, 'review/pack.md'), 'utf8');
    expect(markdown).toContain(`- Page text: ${join(dir, 'snapshots/pricing@1440.yml')} (cut at 200,000 characters)\n`);
  });

  it.each([
    ['a short text', 'short\n'],
    ['a short page that ends with the mark itself', 'short\n[truncated]'],
  ])('is not announced for %s', async (_name, text) => {
    const { cwd, dir } = await project(onePage());
    await writeFile(join(dir, 'snapshots/pricing@1440.yml'), text);
    expect((await review(cwd, [])).code).toBe(0);
    const markdown = await readFile(join(dir, 'review/pack.md'), 'utf8');
    expect(markdown).toContain(`- Page text: ${join(dir, 'snapshots/pricing@1440.yml')}\n`);
    expect(markdown).not.toContain('cut at');
  });
});
