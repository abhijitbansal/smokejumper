import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { buildReviewPack, renderPackMarkdown } from '../src/commands/review-pack';
import { renderJobMarkdown } from '../src/commands/review-visual';
import { fnd, pg, reportOf, RUN_DIR } from './review-pack-shared';

// A code finding that stands on two or more routes of a pack is written once, with its routes; a route names only its own.

const ROUTES = ['/a', '/b', '/c', '/d'];
let next = 0;
const on = (route: string, message: string, over: Partial<Finding> = {}): Finding => fnd((next += 1), route, { source: 'a11y', severity: 'high', message, details: { ruleId: 'color-contrast' }, ...over });
const packOf = (findings: Finding[], routes = ROUTES) => buildReviewPack(reportOf(routes.flatMap((r) => [pg(r, 375), pg(r, 1440)]), findings), RUN_DIR, { maxPages: 25 });
const times = (text: string, part: string): number => text.split(part).length - 1;
/** What `pack.md` says of one route: from its heading to the next one. */
const section = (md: string, route: string): string => (md.split(`## \`${route}\`\n`)[1] ?? '').split('\n## ')[0] as string;

describe('pack.md writes a code finding of several routes once', () => {
  it('names the routes that have it, or those that have not when they are fewer', () => {
    const md = renderPackMarkdown(packOf([on('/a', 'Low contrast at p.lead'), on('/b', 'Low contrast at p.lead'), ...['/a', '/b', '/c'].map((r) => on(r, 'No name at a.icon', { details: { ruleId: 'link-name' } }))]));
    expect(md).toContain(
      'Reported by the code checks on several routes (do not repeat):\n\n- [high] a11y: `Low contrast at p.lead`; on `/a`, `/b`\n- [high] a11y: `No name at a.icon`; on every route but `/d`\n',
    );
    expect([times(md, 'p.lead'), times(md, 'a.icon')]).toEqual([1, 1]);
  });

  it('also when one route has more of the same rule: that route names only what is its own', () => {
    const md = renderPackMarkdown(packOf([...ROUTES.map((r) => on(r, 'Low contrast at p.lead')), on('/b', 'Low contrast at p.note')]));
    expect(md).toContain('Reported by the code checks on every route (do not repeat):\n\n- [high] a11y: `Low contrast at p.lead`\n');
    expect(section(md, '/b')).toContain('- Already reported by the code checks (do not repeat):\n  - [high] a11y: `Low contrast at p.note`');
    expect(section(md, '/b')).not.toContain('p.lead');
    expect(section(md, '/a')).toContain('- Already reported by the code checks: only the lines above.');
  });

  it('takes one element with two measured contrasts for one finding, at the worst severity', () => {
    const md = renderPackMarkdown(packOf([on('/a', 'Low contrast at p.lead (3.1:1, needs 4.5:1)', { severity: 'medium' }), on('/b', 'Low contrast at p.lead (3.9:1, needs 4.5:1)', { severity: 'critical' })]));
    expect(times(md, 'p.lead')).toBe(1);
    expect(md).toContain('- [critical] a11y: `Low contrast at p.lead (3.9:1, needs 4.5:1)`; on `/a`, `/b`');
  });

  it('names the worst severity of a group on one route, critical above high', () => {
    const md = renderPackMarkdown(packOf([on('/a', 'Low contrast at p.lead'), on('/a', 'Low contrast at p.note', { severity: 'critical' })]));
    expect(section(md, '/a')).toContain('[critical] a11y');
    expect(section(md, '/a')).not.toContain('[high]');
  });

  it('keeps findings that differ on their own routes (control)', () => {
    const md = renderPackMarkdown(packOf([on('/a', 'Low contrast at p.lead'), on('/b', 'Low contrast at p.note'), on('/c', 'Low contrast at p.lead', { source: 'perf' })]));
    expect(md).not.toContain('Reported by the code checks on');
    expect(section(md, '/a')).toContain('p.lead');
    expect(section(md, '/b')).toContain('p.note');
    expect(section(md, '/c')).toContain('[high] perf');
  });

  // the routes are in the order of the pack: the one with the most findings first
  it('loses no finding: pack.json holds each on its route or among the shared ones', () => {
    const pack = packOf([on('/a', 'one'), on('/b', 'one'), on('/b', 'two'), on('/c', 'three')]);
    expect(pack.sharedCodeFindings).toEqual([{ severity: 'high', source: 'a11y', message: 'one', routes: ['/b', '/a'] }]);
    expect(Object.fromEntries(pack.routes.map((r) => [r.route, r.codeFindings.map((f) => f.message)]))).toEqual({ '/a': [], '/b': ['two'], '/c': ['three'], '/d': [] });
    expect(packOf([on('/a', 'one')])).not.toHaveProperty('sharedCodeFindings');
  });
});

describe('a picture job names the shared code findings of its own pages alone', () => {
  const job = (routes: string[], findings: Finding[]): string => {
    const pack = packOf(findings);
    const pages = pack.routes.filter((r) => routes.includes(r.route)).map((r) => ({ route: r.route, widths: [], codeFindings: r.codeFindings }));
    return renderJobMarkdown({ job: 1, of: 2, pages }, pack, { siteWide: [], routes: pack.routes });
  };
  const findings = () => [...['/a', '/b', '/c'].map((r) => on(r, 'No name at a.icon')), ...['/b', '/c'].map((r) => on(r, 'Low contrast at p.lead')), ...['/c', '/d'].map((r) => on(r, 'No name at a.other'))];

  it('once for both pages, and under the one page that has it', () => {
    const md = job(['/a', '/b'], findings());
    expect(md).toContain('Reported by the code checks on every page (leave these out):\n- [high] a11y: `No name at a.icon`\n');
    expect(md).toContain('- Already reported by the code checks (leave these out):\n  - [high] a11y: `Low contrast at p.lead`');
    expect([times(md, 'a.icon'), times(md, 'p.lead')]).toEqual([1, 1]);
  });

  it('and nothing of pages it does not have (control)', () => {
    expect(job(['/a', '/b'], findings())).not.toContain('a.other');
  });
});

describe('a long chain of selectors in a code finding', () => {
  const said = (chain: string): string => packOf([on('/a', `Low contrast at ${chain}`)]).routes[0]?.codeFindings[0]?.message ?? '';
  const head = 'body > div.layout.flex.min-h-screen.flex-col > main.container.mx-auto > section.grid.gap-6';

  it('keeps the first two classes of each part it names, with its place', () => {
    expect(said(`${head} > div.card.rounded.border.shadow:nth-of-type(2) > p.text-muted.text-sm.leading-6`)).toBe('Low contrast at … > div.card.rounded:nth-of-type(2) > p.text-muted.text-sm');
  });

  it('is left whole when it is short (control)', () => {
    expect(said('div.card.rounded.border > p.text-muted.text-sm.leading-6')).toBe('Low contrast at div.card.rounded.border > p.text-muted.text-sm.leading-6');
  });
});
