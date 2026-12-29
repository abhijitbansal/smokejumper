import { REVIEWERS, type Reviewer, type Role } from './config.ts';
import type { Judged, ScoringData } from './figures.ts';
import type { Entry } from './loop.ts';
import { SEVERITY_WEIGHT, weightOf } from './rubric3.ts';
import { linesAsOne, type Row } from './score.ts';

/** Every point that a build does not get, with its cause (D639): the parts 1 to 5 of rubric 3, the mean of both reviewers. */
export interface Lost {
  part: 1 | 2 | 3 | 4 | 5;
  site: string;
  points: number;
  /** the kind of loss, the same for every site */
  cause: string;
  what: string;
}

const QUESTIONS = ['the verdict is not clear in 10 seconds', 'the first item is not the right one', 'a card does not say what to do', 'the evidence is not enough', 'there is too much'];
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Each row of a precision that is not real, and what it costs of `points`. A row nobody could check does not count. */
function wrong<T extends Row>(rows: readonly T[], points: number, isGood: (row: T) => boolean): Array<{ row: T; points: number }> {
  const said = rows.filter((row) => row.label !== 'unverified');
  return said.filter((row) => !isGood(row)).map((row) => ({ row, points: points / said.length }));
}

function ofReviewer(judged: Judged, data: ScoringData, who: Reviewer, entries: readonly Entry[], role: Role): Lost[] {
  const { sites } = data;
  const byProblem = new Map(entries.filter((e) => e.kind === 'P').map((e) => [`${e.site} ${e.key}`, e.row]));
  const rowOf = (site: string, id: string): Record<string, unknown> => entries.filter((e) => e.site === site)[Number(id.slice(1))]!.row;
  const one = [0, 1].flatMap((n) => [true, false].flatMap((must) => wrong(judged.counted(role, sites, n, must), (must ? 21 : 9) / 2, (row) => row.label === 'real').map(({ row, points }): Lost => {
    const about = byProblem.get(`${row.site} P ${row.groupKey}`) ?? {};
    return { part: 1, site: row.site, points, cause: `${must ? 'must fix' : 'advice'} ${row.label}: ${text(about.check)}`, what: text(about.message) };
  })));
  const items = judged.listed(role, sites);
  const lists = (['A', 'B'] as const).map((list) => items.filter((i) => i.list === list)).filter((of) => of.length > 0);
  const two = lists.flatMap((of) => of.filter((i) => !i.hit).map((i): Lost => ({ part: 2, site: i.site, points: (20 / lists.length) * (SEVERITY_WEIGHT[i.severity] / weightOf(of)), cause: `not found, ${i.severity}`, what: `list ${i.list}, ${i.item}` })));
  const three = ([['R', 10], ['N', 5]] as const).flatMap(([kind, most]) => {
    const rows = linesAsOne(kind === 'R' ? judged.valued(role, sites) : judged.pooled(kind, role, sites));
    const name = kind === 'R' ? 'AI finding' : 'anomaly';
    if (!rows.some((row) => row.label !== 'unverified')) return [{ part: 3, site: 'all', points: most, cause: `no ${name}`, what: 'none was given' } as Lost];
    return wrong(rows, most, (row) => row.label === 'real' && row.code !== true && (kind === 'R' || row.explained === true)).map(({ row, points }): Lost => {
      const about = rowOf(row.site, row.id);
      if (row.line !== undefined && row.label === 'trivial') return { part: 3, site: row.site, points, cause: 'AI finding: small ones in one line', what: row.line };
      const why = row.label !== 'real' ? row.label : row.code === true ? 'a code check said it' : 'not explained';
      return { part: 3, site: row.site, points, cause: `${name} ${why}: ${text(about.severity)} ${text(about.category) || text(about.kind)}`.trim(), what: `${text(about.route)} ${text(about.title)}`.trim() };
    });
  });
  const four = sites.flatMap((site) => {
    const answers = data.reviewers[who].sites[site]!.clarity![role === 'before' ? 'X' : 'Y']!;
    return answers.flatMap((points, i): Lost[] => (points === 3 ? [] : [{ part: 4, site, points: (3 - points) / sites.length, cause: QUESTIONS[i]!, what: `${points} of 3 from reviewer ${who}` }]));
  });
  const five = judged.five(role, sites).sites.flatMap(({ site, clean, same }): Lost[] => [
    ...(clean ? [] : [{ part: 5 as const, site, points: 5 / sites.length, cause: 'a crawl did not end well', what: 'an exit code above 1, or a page that was not checked' }]),
    ...(same === 1 ? [] : [{ part: 5 as const, site, points: (5 * (1 - same)) / sites.length, cause: 'the crawls differ in must fix', what: `${Math.round(100 * same)} percent the same` }]),
  ]);
  return [...one, ...two, ...three, ...four, ...five];
}

/** The largest first; what both reviewers and both crawls say of one thing is one line. */
export function lostPoints(judged: Record<Reviewer, Judged>, data: ScoringData, entries: readonly Entry[], role: Role): Lost[] {
  const merged = new Map<string, Lost>();
  for (const who of REVIEWERS) {
    for (const lost of ofReviewer(judged[who], data, who, entries, role)) {
      const name = JSON.stringify([lost.part, lost.site, lost.cause, lost.what]);
      const known = merged.get(name);
      if (known === undefined) merged.set(name, { ...lost, points: lost.points / 2 });
      else known.points += lost.points / 2;
    }
  }
  return [...merged.values()].sort((a, b) => b.points - a.points);
}
