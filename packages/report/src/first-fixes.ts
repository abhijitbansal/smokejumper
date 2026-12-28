/**
 * What to fix first, as one list: the problems the checks found and what the AI review saw, in the order of what a visitor loses.
 * The page, `summary.md` and the terminal read it from here, so that a run has one order. It takes nothing away: what it does not
 * hold is counted, and stands on Findings, on Review or in a closed group of the Overview.
 */
import type { Finding, Report, StoredReviewFinding } from '@smokejumper/core';
import { levelOf } from './classify';
import { groupFindings, type FindingGroup } from './groups';
import type { ReportExtras } from './html/extras';
import { byFixOrder, cardsOf, groupLevel, type Card } from './html/fix-cards';
import { BROKEN, isOthersScript, lossOf, MISSING, OTHER, UNUSABLE } from './html/fix-order';
import { shownReport } from './html/shown';
import { THEME } from './html/theme';
import { siteProblems, siteRows, type SiteProblem, type SiteRow } from './site-wide';

export type FirstFix =
  | { kind: 'card'; card: Card; group: FindingGroup }
  | { kind: 'site'; row: SiteRow; group: FindingGroup }
  | { kind: 'ai'; finding: StoredReviewFinding };

type SiteFix = Extract<FirstFix, { kind: 'site' }>;
type CodeFix = Exclude<FirstFix, { kind: 'ai' }>;

export interface FirstFixes {
  shown: FirstFix[];
  /** the problems of the level the list is of that it does not hold: Must fix ones, or Should fix ones when nothing must be fixed */
  more: number;
  /** the AI findings above low importance that it does not hold */
  moreAi: number;
  /** the problems of every page that the list does not show, for a closed group of their own */
  siteRest: SiteProblem[];
  /** whether nothing must be fixed */
  suggestions: boolean;
  /** whether there is anything to fix at all, in the list or in `siteRest` */
  anything: boolean;
}

/** What the order is made from; a renderer with no facts about the specs gives none. */
interface Source {
  report: Report;
  groups: readonly FindingGroup[];
  extras: Pick<ReportExtras, 'specs'>;
}

const RANK: Record<StoredReviewFinding['severity'], number> = { high: 0, medium: 1, low: 2 };

/** The class of an AI finding on the scale of `lossOf`: a medium one that the model is not sure of stands behind a sure one. */
function lossOfAi(f: StoredReviewFinding): number {
  if (f.severity === 'high') return BROKEN;
  return f.confidence === 'high' ? MISSING : UNUSABLE;
}

const isMust = (fix: FirstFix): fix is CodeFix => fix.kind !== 'ai' && fix.group.gating;
const lossOfFix = (fix: FirstFix): number => (fix.kind === 'ai' ? lossOfAi(fix.finding) : lossOf(fix.group));
/** What fails the run stands first, but for a script of another party that did not load: a blocker or that party did it, and the page may well work. */
const tierOf = (fix: FirstFix): number => (isMust(fix) && !isOthersScript(fix.group) ? 0 : 1);

/** Two of one tier and one class: the model's before the check's, which here only warns; then each by its own order. */
function byOrder(source: Source): (a: FirstFix, b: FirstFix) => number {
  const code = byFixOrder(source);
  return (a, b) => {
    const first = tierOf(a) - tierOf(b) || lossOfFix(a) - lossOfFix(b);
    if (first !== 0) return first;
    if (a.kind === 'ai' && b.kind === 'ai') return RANK[a.finding.confidence] - RANK[b.finding.confidence];
    if (a.kind === 'ai' || b.kind === 'ai') return a.kind === 'ai' ? -1 : 1;
    return code(a.group, b.group);
  };
}

/** A row of problems of every page as one group: what fails the run or costs a visitor something is a fix like any other. */
function siteFix(row: SiteRow): SiteFix {
  const [lead] = row.problems as [SiteProblem];
  return { kind: 'site', row, group: { ...lead.led, routes: row.routes, members: row.problems.flatMap((p) => p.led.members) } };
}
const leadsList = ({ group }: { group: FindingGroup }): boolean => group.gating || (levelOf(group) === 'should' && lossOf(group) < OTHER);

const problemsOf = (fix: FirstFix): number => (fix.kind === 'card' ? fix.card.groups.length : fix.kind === 'site' ? fix.row.problems.length : 1);
export const countOf = (fixes: readonly FirstFix[]): number => fixes.reduce((sum, fix) => sum + problemsOf(fix), 0);

/** Every fix the list may hold, in order, and all the problems of every page. */
function allFixes(source: Source): { fixes: FirstFix[]; sited: SiteFix[]; live: FindingGroup[] } {
  const site = siteProblems(source.report, source.groups);
  const sited = siteRows(site).map(siteFix);
  const leading = sited.filter(leadsList);
  const elsewhere = new Set(site.map((problem) => problem.group));
  const live = source.groups.filter((g) => ['must', 'should'].includes(groupLevel(g)));
  const cards = cardsOf(live.filter((g) => !elsewhere.has(g)).sort(byFixOrder(source)));
  const ai = (source.report.review?.findings ?? []).filter((f) => f.severity !== 'low');
  const fixes: FirstFix[] = [...leading, ...cards.map((card): FirstFix => ({ kind: 'card', card, group: card.group })), ...ai.map((finding): FirstFix => ({ kind: 'ai', finding }))];
  return { fixes: fixes.sort(byOrder(source)), sited, live };
}

/**
 * The first fixes: the first few of what fails the run, then the strongest of the rest, of which some always have a place, so that
 * many failures of one kind do not hide them. Beside failures, a warning that costs a visitor nothing known is advice and stays out.
 */
export function firstFixes(source: Source): FirstFixes {
  const { fixes, sited, live } = allFixes(source);
  const { fixesShown, othersShown, suggestionsShown } = THEME.layout;
  const must = fixes.filter(isMust);
  const others = fixes.filter((fix) => !isMust(fix) && (must.length === 0 || lossOfFix(fix) < OTHER));
  const picked = new Set<FirstFix>([...must.slice(0, fixesShown), ...others.slice(0, must.length === 0 ? suggestionsShown : othersShown)]);
  const left = (must.length === 0 ? others.filter((fix) => fix.kind !== 'ai') : must).filter((fix) => !picked.has(fix));
  return {
    shown: fixes.filter((fix) => picked.has(fix)),
    more: countOf(left),
    moreAi: others.filter((fix) => fix.kind === 'ai' && !picked.has(fix)).length,
    siteRest: sited.filter((fix) => !picked.has(fix)).flatMap((fix) => fix.row.problems),
    suggestions: must.length === 0,
    anything: fixes.length > 0 || live.length > 0,
  };
}

/** The fixes that fail the run, in the order of the page: the finding each is named by, and how many findings it mends. */
export function mustFixOrder(report: Report): Array<{ first: Finding; findings: number }> {
  const read = shownReport(report);
  const { fixes } = allFixes({ report: read, groups: groupFindings(read.findings), extras: {} });
  return fixes.filter(isMust).map(({ group }) => ({ first: group.first, findings: group.members.length }));
}
