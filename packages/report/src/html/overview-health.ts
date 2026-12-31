/**
 * The first block of the Overview: did the run pass, in one sentence; what it covered; whether anything was slow; whether an AI
 * looked. Every fact is read from the report's data.
 */
import { ciNote, reportOnlyNote, countPhrase, countRun, gateCounts, gatePhrase,type Finding, type Report } from '@smokejumper/core';
import { levelOf, reviewState } from '../classify';
import { crashMessage } from '../crash';
import { escapeHtml as e } from '../escape';
import { incompleteCauses, incompleteReasons, joinCauses, reasonCauses } from '../incomplete';
import { coverageFacts } from '../review-coverage';
import { coverageLine } from './compare-coverage';
import type { FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { draftJourneys, draftsLine, journeysLine, judgmentsLine } from './overview-explain';
import { uncheckedFacts } from './overview-limits';
import { fmtMs, verdictOf } from './parts';
import { secs } from './perf-slow';
import { slowestLoad, slowestRequest } from './speed-facts';
import { chosenRun } from './tab-compare';
import { THEME } from './theme';

const icon = (path: string): string => `<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(path)}"/></svg>`;

/** The routes the run could not or did not check, as the verdict counts them: nothing below zero. */
const checkedRoutes = (routes: number, notChecked: number): number => Math.max(0, routes - notChecked);

/**
 * The sentence of a failed run: the problems to fix and the routes that could not be checked, each only when there is one. A
 * page that did not load is a route that could not be checked, not a problem. `behind` follows the problems. `summary.md` says
 * the same sentence, so that one run has one number.
 */
export function failSentence(report: Report, groups: readonly FindingGroup[], behind = ''): string {
  const problems = groups.filter((g) => g.gating && g.status !== 'suppressed' && g.first.source !== 'page').length;
  const { total, unit } = uncheckedFacts(report);
  if (problems > 0 && total > 0) return COPY.verdict.failAndUnchecked(problems, total, unit, behind);
  if (total > 0) return COPY.verdict.uncheckedOnly(total, unit);
  return `${COPY.verdict.mustFixOnly(problems)}${behind}`;
}

/**
 * The sentence of a passed run: that journeys of draft specs failed, so that "Passed" never stands alone beside them; else
 * how many suggestions on how many routes, or that the run is clean. It is one of the three: the header and the list count
 * the suggestions too, and the first screen has no room for two sentences (D364).
 */
function passSentence(ctx: PageCtx, { routes, redirected }: ReturnType<typeof countRun>): string {
  const checked = routes - redirected;
  const failed = draftJourneys(ctx.report);
  if (failed !== null) return failed;
  const suggestions = ctx.groups.filter((g) => {
    const level = levelOf({ gating: false, severity: g.severity, status: g.status });
    return !g.gating && (level === 'should' || level === 'look');
  });
  if (suggestions.length === 0) return checked === 0 && redirected > 0 ? COPY.verdict.passRedirected(redirected) : COPY.verdict.passClean(checked);
  return COPY.verdict.passWithSuggestions(suggestions.length, new Set(suggestions.flatMap((g) => g.routes)).size);
}

/** The sentence and the line under it of an incomplete run (exit 3, or exit 2 after a crash): the crash that stopped it, or the cause the report records. */
interface IncompleteView {
  sentence: string;
  /** what the line under the sentence says; empty when the sentence already names the one cause */
  cause: string;
}

/**
 * An exit 3 run says what happened, from the data the report has: the budget ran out (the run did stop early), routes could not
 * be checked, a check threw on a page pass, a flow needs a model. The first of them is the sentence; the line under it lists every
 * cause when there are two or more, and always after a budget (which says what the budget was). An exit 2 run (a crash) has one
 * cause, the crash message, and gets it first.
 */
function incompleteView(report: Report, counts: ReturnType<typeof countRun>): IncompleteView {
  // a route that redirects as its spec expects is in no count of checked routes (D571)
  const total = counts.routes - counts.redirected;
  if (report.summary.exitCode === 2) return { sentence: COPY.verdict.incomplete(checkedRoutes(total, counts.notChecked), total), cause: COPY.verdict.crashed(crashMessage(report) ?? 'see the warnings') };
  const why = incompleteReasons(report);
  const checked = checkedRoutes(total, counts.notChecked);
  // routes skipped for the budget are the budget's cause already, so they are not a second one; routes that a page finding names (unreachable, sent to a login) are another (R11)
  const unchecked = uncheckedFacts(report);
  const uncheckedCause = counts.notChecked > 0 && !why.budget ? [COPY.verdict.uncheckedOnly(counts.notChecked)] : why.budget && unchecked.total > 0 ? [COPY.verdict.uncheckedOnly(unchecked.total, unchecked.unit)] : [];
  const causes = [...uncheckedCause, ...reasonCauses(why)];
  const stoppedEarly = why.budget || causes.length === 0;
  const sentence = stoppedEarly
    ? COPY.verdict.incomplete(checked, total)
    : why.refused > 0
      ? COPY.verdict.incompleteRefused(why.refused)
      : counts.notChecked > 0
      ? COPY.verdict.incompleteUnchecked(checked, total)
      : why.pagesThrew > 0
        ? COPY.verdict.incompleteThrew(why.pagesThrew)
        : why.unreadLinks
          ? COPY.verdict.incompleteLinks
          : why.lostSignIn
            ? COPY.verdict.incompleteSignIn
            : why.needModel > 0 || why.ambiguous === 0
              ? COPY.verdict.incompleteNeedModel(why.needModel)
              : COPY.verdict.incompleteAmbiguous(why.ambiguous);
  const listed = causes.length === 0 ? incompleteCauses(report) : causes;
  return { sentence, cause: stoppedEarly || listed.length > 1 ? COPY.verdict.incompleteBecause(joinCauses(listed)) : '' };
}

function verdictBlock(ctx: PageCtx): string {
  const { report } = ctx;
  const v = verdictOf(report);
  const counts = countRun(report);
  const incomplete = v.cls === 'incomplete' ? incompleteView(report, counts) : undefined;
  const sentence = incomplete?.sentence ?? (v.cls === 'fail' ? failSentence(report, ctx.groups) : passSentence(ctx, counts));
  const cause = incomplete === undefined || incomplete.cause === '' ? '' : `<p class="cause">${e(incomplete.cause)}</p>`;
  const drafts = v.cls === 'pass' ? draftsLine(report) : v.cls === 'incomplete' ? journeysLine(report) : '';
  const explained = `${drafts}${judgmentsLine(report)}`;
  const word = v.cls === 'pass' && draftJourneys(report) !== null ? COPY.verdict.wordDrafts : COPY.verdict.word[v.cls];
  // how strong the gate was stands with the verdict it qualifies, ahead of the screen-size visits (D563)
  const gate = `<small data-field="gate">${e(COPY.overview.gate(gatePhrase(gateCounts(report))))}</small>`;
  const note = ciNote(report);
  const ci = note === null ? '' : `<p class="cause" data-field="ci">${e(note)}</p>`;
  const only = reportOnlyNote(report);
  const reportOnly = only === null ? '' : `<p class="cause" data-field="report-only">${e(only)}</p>`;
  return `${reportOnly}<div data-part="verdict" data-verdict="${v.cls}">${icon(THEME.icons[v.cls])}<strong>${e(word)}</strong> <span>${e(sentence)}</span> ${gate}</div>${cause}${ci}${explained}`;
}

type SlowBand = 'warn' | 'fail';
type SlowFinding = { band: SlowBand; actual: number | null; threshold: number | null; gating: boolean };
const SLOW_RULES: ReadonlySet<unknown> = new Set(['slow-load', 'slow-request']);

const MS_PER_SECOND = 1000;
const finiteNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The unsuppressed slow-load and slow-request findings, with their band, measured value and the limit the check judged it by. */
function slowFindings(report: Report): SlowFinding[] {
  const found: SlowFinding[] = [];
  for (const f of report.findings as readonly Finding[]) {
    const band = f.details?.band;
    if (f.source !== 'perf' || f.status === 'suppressed' || !SLOW_RULES.has(f.details?.ruleId) || (band !== 'warn' && band !== 'fail')) continue;
    found.push({ band, actual: finiteNumber(f.details?.actual), threshold: finiteNumber(f.details?.threshold), gating: f.gating });
  }
  return found;
}

/** The worst time as the Performance tab says its rows: milliseconds under a second, else `secs` (`12 s`, `12.4 s`), never `12.0 s` (F11). */
function worstOf(values: ReadonlyArray<number | null>): string {
  const worst = Math.max(0, ...values.filter((v): v is number => v !== null));
  return worst < MS_PER_SECOND ? fmtMs(worst) : secs(worst);
}

/**
 * The limit the sentence names, as written in the config (`5 s`, `2.5 s`, `800 ms`), or undefined when no finding stored one. The limits
 * are `perf.slowWarnMs` and `perf.slowFailMs`, so they are read from the findings and never fixed in the copy. Under several limits
 * (a request still open past the fail limit carries the fail limit, the others the warn limit) the lowest is named: every finding is over it.
 */
function limitText(slow: readonly SlowFinding[]): string | undefined {
  const limits = slow.map((s) => s.threshold).filter((t): t is number => t !== null && t > 0);
  if (limits.length === 0) return undefined;
  const ms = Math.min(...limits);
  return ms < MS_PER_SECOND ? `${ms} ms` : `${ms / MS_PER_SECOND} s`;
}

function speedLine(ctx: PageCtx): string {
  const slow = slowFindings(ctx.report);
  const failed = slow.filter((s) => s.band === 'fail');
  const warned = slow.filter((s) => s.band === 'warn');
  const label = `<b>${e(COPY.overview.speedLabel)}</b> `;
  if (failed.length > 0) {
    return `<li data-part="speed" data-band="fail">${label}${e(COPY.overview.speedFail(failed.length, worstOf(failed.map((s) => s.actual)), limitText(failed), failed.some((s) => s.gating)))}</li>`;
  }
  if (warned.length > 0) {
    return `<li data-part="speed" data-band="warn">${label}${e(COPY.overview.speedWarn(warned.length, worstOf(warned.map((s) => s.actual)), limitText(warned)))}</li>`;
  }
  const load = slowestLoad(ctx.report);
  if (load !== null) return `<li data-part="speed" data-band="ok">${label}${e(COPY.overview.speedOk(fmtMs(load)))}</li>`;
  const request = slowestRequest(ctx);
  const text = request === null ? COPY.overview.speedNone : COPY.overview.speedRequestOnly(fmtMs(request));
  return `<li data-part="speed">${label}${e(text)}</li>`;
}

/** The distinct offered routes a review says it looked at, or null when the reviewer gave no list (`coverageFacts` counts it for every place that says it). */
function reviewedRoutes(report: Report): number | null {
  const coverage = report.review?.coverage;
  return coverage === undefined ? null : coverageFacts(coverage).reviewedRoutes;
}

/** The one sentence of the review's state, with the coverage it can name. */
export function reviewSentence(report: Report): string {
  const state = reviewState(report);
  switch (state) {
    case 'not-recorded':
      return COPY.ai.notRecorded;
    case 'not-run':
      return report.reviewStatus === undefined ? COPY.ai.notRecorded : COPY.ai.notRun(report.reviewStatus.reason);
    case 'judge-only':
      return COPY.ai.judgeOnly;
    case 'ran':
    case 'ran-empty': {
      const suggestions = report.review?.findings.length ?? 0;
      const coverage = report.review?.coverage;
      if (coverage === undefined) return COPY.ai.lineNoCoverage(suggestions);
      const offered = coverage.offered.length;
      const reviewed = reviewedRoutes(report);
      if (state === 'ran') return reviewed === null ? COPY.ai.lineRanPack(offered, suggestions) : COPY.ai.lineRan(reviewed, offered, suggestions);
      return reviewed === null ? COPY.ai.lineRanEmptyPack(offered) : COPY.ai.lineRanEmpty(reviewed, offered);
    }
  }
}

function aiLine(report: Report): string {
  return `<li data-part="ai-line" data-state="${reviewState(report)}"><b>${e(COPY.ai.badge)}</b> ${e(reviewSentence(report))}</li>`;
}

/** How many git-lfs files were not compared; 0 for a missing, zero or invalid count (a hand-edited report). */
export function notComparedCount(count: number | undefined): number {
  return Number.isInteger(count) && (count as number) >= 1 ? (count as number) : 0;
}

/** The mark of a run made on a tree with uncommitted changes, and of the git-lfs files not compared; nothing when the tree was clean or its state is not known. */
function dirtyMark(report: Report): string {
  const git = report.run.git;
  const dirty = git?.dirty === true ? ` <span data-part="dirty">${e(COPY.run.dirty(git.changedFiles))}</span>` : '';
  const left = notComparedCount(git?.notCompared);
  return left > 0 ? `${dirty} <span data-part="not-compared">${e(COPY.run.notCompared(left))}</span>` : dirty;
}

/** The health block: the verdict sentence, what the run covered, the speed line and the AI line. */
export function healthBlock(ctx: PageCtx): string {
  const { report } = ctx;
  const covered = `<p class="covered"><span data-field="count">${e(countPhrase(countRun(report)))}</span>${dirtyMark(report)}</p>`;
  // beside the verdict: what the run checked less than the one the page compares it with (D419)
  const compared = coverageLine(chosenRun(ctx.extras.compare), verdictOf(report).label);
  return `<div data-part="health">${verdictBlock(ctx)}${compared}${covered}<ul class="signals">${speedLine(ctx)}${aiLine(report)}</ul></div>`;
}
