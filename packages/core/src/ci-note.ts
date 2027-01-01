// What a CI run left out, and whether its result counts, in one sentence each, so that a green job is not read as a full run
// (D611, D677). The terminal, summary.md and the page all print these.
import { checkedAnyPage } from './gate';
import type { Report } from './types';

type Withheld = NonNullable<NonNullable<Report['run']['ci']>['withheld']>;

/** The pages that a crawl found and did not open. */
function crawlParts({ crawl }: Report['run']): string[] {
  const more = crawl?.moreFound ?? 0;
  return crawl === undefined || more === 0 ? [] : [`${more} more ${more === 1 ? 'page was' : 'pages were'} found and not opened (crawl.maxPages is ${crawl.maxPages})`];
}

function aiParts(ai: NonNullable<Report['run']['ci']>['ai']): string[] {
  if (ai === 'on') return [];
  return [ai === 'off' ? 'AI off, so no model was called' : 'AI is on and no model key is set, so no model was called'];
}

const NO_SECRETS = 'GitHub gives this pull request no secrets';

/** What GitHub kept the run from (0.10.0). */
function withheldParts(mode: Report['run']['mode'], withheld: Withheld | undefined, isUntested: boolean): string[] {
  if (withheld === undefined) return [];
  if (mode === 'crawl') return [`signed-in pages were not checked, because ${NO_SECRETS}`];
  if (isUntested) return [`nothing was tested: the specs this change affects need a sign-in, and ${NO_SECRETS}`];
  const count = withheld.specs.length + withheld.more;
  return [`${count} ${count === 1 ? 'spec that needs' : 'specs that need'} a sign-in did not run, because ${NO_SECRETS}`];
}

/** Null for a run that is no CI run, and for one that left nothing out. */
export function ciNote(report: Report): string | null {
  const { ci, changed, looked, mode } = report.run;
  if (ci === undefined) return null;
  const parts: string[] = [];
  // a run that stopped before its first page has affected specs and no page
  const noPage = changed !== undefined && report.pages.length === 0;
  const affected = (report.impact?.affected ?? []).length;
  // with a spec left to run, a run without a page did not complete
  const allWithheld = noPage && ci.withheld !== undefined && report.summary.exitCode === 0;
  parts.push(...withheldParts(mode, ci.withheld, allWithheld));
  if (allWithheld) {
    // said above, with the reason
  } else if (noPage && affected === 0) parts.push('no spec is affected by this change, so nothing was tested');
  else if (changed !== undefined) parts.push('only the specs the change affects ran');
  const off = looked?.off ?? [];
  if (off.length > 0) parts.push(`checks switched off: ${off.join(', ')}`);
  if (mode === 'crawl') parts.push(...crawlParts(report.run));
  // a crawl never calls a model, whatever `ci.ai` says: that alone leaves nothing out
  if (mode === 'crawl' && parts.length > 0) parts.push('a crawl calls no model');
  if (mode !== 'crawl') parts.push(...aiParts(ci.ai));
  const unrun = report.summary.flows.needModel ?? 0;
  // an incomplete run (exit 3) has a line of its own that names these flows
  if (report.summary.exitCode !== 3) {
    const ambiguous = report.summary.flows.ambiguous ?? 0;
    const model = unrun - ambiguous;
    if (model > 0) parts.push(`${model} ${model === 1 ? 'flow that needs' : 'flows that need'} a model did not run`);
    if (ambiguous > 0) parts.push(`${ambiguous} ${ambiguous === 1 ? 'flow' : 'flows'} stopped by a name that several elements have did not run`);
  }
  return parts.length === 0 ? null : `CI did not run everything: ${parts.join('; ')}.`;
}

/**
 * What to say ahead of a verdict that does not count (`ci.gate: false`). Null when it counts, for a run that passed, and for a broken
 * one (exit 2) or one that checked no page, which fail the job all the same.
 */
export function reportOnlyNote(report: Report): string | null {
  const { run, summary } = report;
  if (run.ci?.gate !== false || (summary.exitCode !== 1 && summary.exitCode !== 3) || !checkedAnyPage(report)) return null;
  const would = summary.exitCode === 3 ? 'did not complete' : 'would have failed';
  return `Report only: this run ${would}, but the config says ci.gate: false.`;
}
