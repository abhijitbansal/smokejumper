import { REVIEWERS, type Role } from './config.ts';
import type { LoopFigures } from './loop.ts';
import { fixed, sum } from './numbers.ts';
import { totalOf } from './score.ts';

/** The figures of the loop as Markdown. They are for work between releases and no score. */

const PARTS = ['1 findings are true (30)', '2 real problems are found (20)', '3 AI review adds value (15)', '4 next fix is clear (15)', '5 runs finish and repeat (10)'];
const COLUMNS = REVIEWERS.flatMap((who) => (['before', 'after'] as const).map((role) => ({ who, role })));
const MOST_LINES = 40;
const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

export function printedLoop({ reviewers, sites, asked, lost, notRead }: LoopFigures): string {
  const of = (parts: readonly number[]): string => `${fixed(sum(parts), 1)} (${parts.map((p) => fixed(p, 1)).join(', ')})`;
  const causes = new Map<string, { points: number; count: number; sites: Set<string> }>();
  for (const { part, cause, points, site } of lost) {
    const name = `${part} | ${cause}`;
    const known = causes.get(name) ?? { points: 0, count: 0, sites: new Set() };
    causes.set(name, { points: known.points + points, count: known.count + 1, sites: known.sites.add(site) });
  }
  const unlabelled = (role: Role): number => new Set(asked.filter((a) => a.variant === role).map((a) => `${a.site} ${a.key}`)).size;
  return [
    '**The loop, no score (D639).** Of 90: part 6 is not in it.',
    '',
    '| Part (points) | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    ...PARTS.map((name, i) => row([name, ...COLUMNS.map(({ who, role }) => fixed(reviewers[who][role].parts[i]!, 1))])),
    row(['**total**', ...COLUMNS.map(({ who, role }) => (reviewers[who][role].total === undefined ? `none: ${unlabelled(role)} without a label` : `**${reviewers[who][role].total}**`))]),
    row(['the same by rubric 3 (D657): parts 1 to 5', ...COLUMNS.map(({ who, role }) => (reviewers[who][role].total === undefined ? 'none' : totalOf(reviewers[who][role].rubric3)))]),
    ...(COLUMNS.some(({ who, role }) => reviewers[who][role].apart !== undefined) ? [row(['part 3, every joined finding by itself (D650)', ...COLUMNS.map(({ who, role }) => fixed(reviewers[who][role].apart ?? reviewers[who][role].parts[2]!, 1))])] : []),
    '',
    ...(notRead.length === 0 ? [] : [`Part 4 is still that of the build before on: ${notRead.join(', ')}.`, '']),
    '| Site, mean of both | before | after |',
    '|---|---|---|',
    ...sites.map(({ site, before, after }) => row([site, of(before), of(after)])),
    '',
    '## Where the points go, by rubric 3',
    '',
    '| Part | Cause | Points | Times | Sites |',
    '|---|---|---|---|---|',
    ...[...causes].sort(([, a], [, b]) => b.points - a.points).slice(0, MOST_LINES).map(([name, c]) => row([name, fixed(c.points, 2), String(c.count), String(c.sites.size)])),
    '',
    'Every single one is in `loop.json`, under `lost`.',
  ].join('\n');
}
