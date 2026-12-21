/**
 * The first block of the Overview: did the run pass, in one sentence; what it covered; whether anything was slow; whether an AI
 * looked. Every fact is read from the report's data.
 */
import { countPhrase, countRun, type Finding, type Report } from '@smokejumper/core';
import { levelOf, reviewState } from '../classify';
import { crashMessage } from '../crash';
import { escapeHtml as e } from '../escape';
import { incompleteCauses, incompleteReasons, joinCauses, reasonCauses } from '../incomplete';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { uncheckedFacts } from './overview-limits';
import { fmtMs, verdictOf } from './parts';
import { THEME } from './theme';

const icon = (path: string): string => `<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(path)}"/></svg>`;

/** The routes the run could not or did not check, as the verdict counts them: nothing below zero. */
const checkedRoutes = (routes: number, notChecked: number): number => Math.max(0, routes - notChecked);

/** The sentence of a failed run: the problems to fix and the routes that could not be checked, each only when there is one. */
function failSentence(ctx: PageCtx): string {
  const problems = ctx.groups.filter((g) => g.gating && g.status !== 'suppressed' && g.first.source !== 'page').length;
  const { total, unit } = uncheckedFacts(ctx.report);
  if (problems > 0 && total > 0) return COPY.verdict.failAndUnchecked(problems, total, unit);
  if (total > 0) return COPY.verdict.uncheckedOnly(total, unit);
  return COPY.verdict.mustFixOnly(problems);
}

/** The sentence of a passed run: clean, or how many suggestions on how many routes. */
function passSentence(ctx: PageCtx, routes: number): string {
  const suggestions = ctx.groups.filter((g) => {
    const level = levelOf({ gating: false, severity: g.severity, status: g.status });
    return !g.gating && (level === 'should' || level === 'look');
  });
  if (suggestions.length === 0) return COPY.verdict.passClean(routes);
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
  if (report.summary.exitCode === 2) return { sentence: COPY.verdict.incomplete(checkedRoutes(counts.routes, counts.notChecked), counts.routes), cause: COPY.verdict.crashed(crashMessage(report) ?? 'see the warnings') };
  const why = incompleteReasons(report);
  const checked = checkedRoutes(counts.routes, counts.notChecked);
  // routes skipped for the budget are the budget's cause already, so they are not a second one
  const causes = [...(counts.notChecked > 0 && !why.budget ? [COPY.verdict.uncheckedOnly(counts.notChecked)] : []), ...reasonCauses(why)];
  const stoppedEarly = why.budget || causes.length === 0;
  const sentence = stoppedEarly
    ? COPY.verdict.incomplete(checked, counts.routes)
    : counts.notChecked > 0
      ? COPY.verdict.incompleteUnchecked(checked, counts.routes)
      : why.pagesThrew > 0
        ? COPY.verdict.incompleteThrew(why.pagesThrew)
        : COPY.verdict.incompleteNeedModel(why.needModel);
  const listed = causes.length === 0 ? incompleteCauses(report) : causes;
  return { sentence, cause: stoppedEarly || listed.length > 1 ? COPY.verdict.incompleteBecause(joinCauses(listed)) : '' };
}

function verdictBlock(ctx: PageCtx): string {
  const { report } = ctx;
  const v = verdictOf(report);
  const counts = countRun(report);
  const incomplete = v.cls === 'incomplete' ? incompleteView(report, counts) : undefined;
  const sentence = incomplete?.sentence ?? (v.cls === 'fail' ? failSentence(ctx) : passSentence(ctx, counts.routes));
  const cause = incomplete === undefined || incomplete.cause === '' ? '' : `<p class="cause">${e(incomplete.cause)}</p>`;
  return `<div data-part="verdict" data-verdict="${v.cls}">${icon(THEME.icons[v.cls])}<strong>${e(COPY.verdict.word[v.cls])}</strong> <span>${e(sentence)}</span></div>${cause}`;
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

const worstOf = (values: ReadonlyArray<number | null>): number => Math.max(0, ...values.filter((v): v is number => v !== null));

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

/**
 * The slowest page load a page pass stored, or null. The `perf` check keeps the load time it judged as `metrics.loadMs`
 * (`PerfSession.metrics` in `packages/checks/src/perf.ts`); a run without `perf`, or a page whose load time could not be read,
 * has none and the line says "not measured". The page duration and the LCP are not a load time and are not read.
 */
function slowestLoad(report: Report): number | null {
  const loads = report.pages
    .filter((p) => p.kind === 'page' && p.skipped === undefined)
    .map((p) => p.metrics.loadMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return loads.length === 0 ? null : Math.max(...loads);
}

/** The slowest request the network summary names, in ms, or null. */
function slowestRequest(ctx: PageCtx): number | null {
  const times = (ctx.extras.network?.pages ?? []).flatMap((p) => p.slowest.map((c) => c.ms)).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return times.length === 0 ? null : Math.max(...times);
}

function speedLine(ctx: PageCtx): string {
  const slow = slowFindings(ctx.report);
  const failed = slow.filter((s) => s.band === 'fail');
  const warned = slow.filter((s) => s.band === 'warn');
  const label = `<b>${e(COPY.overview.speedLabel)}</b> `;
  if (failed.length > 0) {
    return `<li data-part="speed" data-band="fail">${label}${e(COPY.overview.speedFail(failed.length, fmtMs(worstOf(failed.map((s) => s.actual))), limitText(failed), failed.some((s) => s.gating)))}</li>`;
  }
  if (warned.length > 0) {
    return `<li data-part="speed" data-band="warn">${label}${e(COPY.overview.speedWarn(warned.length, fmtMs(worstOf(warned.map((s) => s.actual))), limitText(warned)))}</li>`;
  }
  const load = slowestLoad(ctx.report);
  if (load !== null) return `<li data-part="speed" data-band="ok">${label}${e(COPY.overview.speedOk(fmtMs(load)))}</li>`;
  const request = slowestRequest(ctx);
  const text = request === null ? COPY.overview.speedNone : COPY.overview.speedRequestOnly(fmtMs(request));
  return `<li data-part="speed">${label}${e(text)}</li>`;
}

/**
 * The distinct offered routes a review says it looked at, or null when the reviewer gave no list. The list is the reviewer's
 * own words: a route the pack did not hold is not one of the offered routes, so it is not counted ("N of M" never has N above M).
 */
function reviewedRoutes(report: Report): number | null {
  const coverage = report.review?.coverage;
  if (coverage?.reviewed === undefined) return null;
  const offered = new Set(coverage.offered.map((o) => o.route));
  return new Set(coverage.reviewed.map((r) => r.route).filter((route) => offered.has(route))).size;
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
  const covered = `<p class="covered">${e(countPhrase(countRun(report)))}${dirtyMark(report)}</p>`;
  return `<div data-part="health">${verdictBlock(ctx)}${covered}<ul class="signals">${speedLine(ctx)}${aiLine(report)}</ul></div>`;
}
