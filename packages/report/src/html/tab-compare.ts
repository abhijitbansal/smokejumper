/**
 * The Compare tab (v0.4, design section 4): this run against up to 10 earlier runs, and a history of up to 20. A labelled select
 * picks the run; the script shows that comparison only. Without the script every comparison is on the page, one under another,
 * each under its own heading (the select is `hidden` in the markup, because it does nothing without the script). The page is drawn
 * from `extras.compare`, which the CLI makes when it renders; without runs the tab says why in one sentence and names the command.
 * Printing writes what is shown, so a comparison is in the page once, not once more for the print. With the script, charts of the
 * same numbers stand above the tables (D415, `chart-panel.ts`); they are not printed.
 */
import { escapeHtml as e } from '../escape';
import { chartsOf, pairsBlock } from './chart-panel';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { lineShares } from './compare-coverage';
import { comparedRun, newCount } from './compare-run';
import { listEnv } from './compare-lists';
import { historyPanel } from './compare-history';
import { COMPARE_RUNS_MAX, type CompareExtras, type ComparedRun } from './extras';
import { fmtCollected } from './parts';

/** The runs the page compares with: at most 10, in the order given (the CLI puts a chosen run that the 10 newest do not hold first, and keeps the list at 10). */
export function comparedRuns(compare: CompareExtras | undefined): ComparedRun[] {
  return compare === undefined ? [] : compare.runs.slice(0, COMPARE_RUNS_MAX);
}

/** The comparison that shows first: the run `selected` names, else the first. */
export function chosenRun(compare: CompareExtras | undefined): ComparedRun | undefined {
  const runs = comparedRuns(compare);
  return runs.find((r) => r.ref === compare?.selected) ?? runs[0];
}

function picker(runs: readonly ComparedRun[], chosen: ComparedRun): string {
  const options = runs.map((r) => `<option value="${e(r.ref)}"${r === chosen ? ' selected' : ''}>${e(COPY.compare.option(fmtCollected(r.startedAt), COPY.compare.verdict[r.verdict], r.ref))}</option>`);
  return `<div class="cmp-pick" data-part="cmp-pick" hidden><label for="cmp-run">${e(COPY.compare.pickLabel)}</label><select id="cmp-run">${options.join('')}</select></div>`;
}

/** The sentence that says why there is no comparison, and the command that makes one. */
function missing(compare: CompareExtras | undefined): string {
  const reason = compare === undefined ? 'absent' : (compare.none ?? 'no-earlier-run');
  return `<p data-part="cmp-none">${e(COPY.compare.none[reason])}</p>${otherRunLine()}`;
}

const otherRunLine = (): string => `<p class="muted" data-part="cmp-command">${e(COPY.compare.otherRun)} <code>${e(COPY.compare.commandOther)}</code>.</p>`;

/** The words of the tab strip: what the number counts is new problems against the run that shows first. */
export function compareCount(compare: CompareExtras | undefined): { count: number; countLabel: string; countName: string } | null {
  const run = chosenRun(compare);
  if (run === undefined) return null;
  const n = newCount(run);
  return { count: n, countLabel: COPY.compare.tabCount(n), countName: COPY.compare.tabName(n) };
}

export function renderCompare(ctx: PageCtx): string {
  const { compare } = ctx.extras;
  const runs = comparedRuns(compare);
  const chosen = chosenRun(compare);
  const charts = chartsOf(ctx);
  const history = historyPanel(compare?.history ?? [], compare?.historyCut === true, charts);
  const hint = `<p data-part="hint">${e(COPY.compare.hint)}</p>`;
  if (chosen === undefined) return `${hint}${missing(compare)}${history}`;
  const env = listEnv(ctx);
  const caveats = `<p class="muted" data-part="cmp-caveats">${e(COPY.compare.oneSample)} ${e(COPY.compare.aiNotCompared)}</p>`;
  const lines = lineShares(runs, chosen);
  const sections = runs.map((run, at) => comparedRun(run, at, ctx, env, pairsBlock(charts?.pairs[at], at), lines[at]));
  return `${hint}${picker(runs, chosen)}${caveats}${otherRunLine()}<div data-part="cmp-runs">${sections.join('')}</div>${history}`;
}
