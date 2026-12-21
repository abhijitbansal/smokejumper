// From the ids a person names to the entries of `smokejumper/ignore.json` (D413). All or nothing: one id that cannot be taken stops all.
import { entryText, findingId, MAX_IGNORE_MESSAGE, MAX_IGNORE_ROUTE, MAX_IGNORE_RULE, neverIgnored, type Finding, type IgnoreEntry, type Report } from '@smokejumper/core';
import { MAX_IGNORE_REASON } from '@smokejumper/spec';
import { plainLine } from './text';

export interface IgnoreRequest {
  id: string;
  everywhere: boolean;
}

export interface EntrySource {
  report: Report;
  /** `<name>/<id>` or the folder of the run, and its report file, for the messages */
  run: string;
  reportFile: string;
  reason: string;
  now: Date;
}

/** A reason is one line that says something, no longer than the file takes. */
export const reasonFits = (reason: string): boolean => reason.trim() !== '' && reason.length <= MAX_IGNORE_REASON && !/[\r\n]/.test(reason);

/** What stops one request, or null. */
function problemOf(finding: Finding | undefined, request: IgnoreRequest, source: EntrySource): string | null {
  const { id, everywhere } = request;
  if (finding === undefined) {
    return `no finding ${id} in run ${source.run}. The id of a finding is findings[].id of ${source.reportFile}; --run reads another run`;
  }
  // the entry is matched by the fingerprint and read by its message: a report that does not hold the two together was changed
  if (findingId(finding.fingerprint) !== id) {
    return `cannot ignore ${id}: its id does not belong to its fingerprint in ${source.reportFile}, so the report was changed; run again`;
  }
  const refused = neverIgnored(finding, everywhere);
  if (refused !== null) return `cannot ignore ${id}${everywhere && finding.source !== 'page' ? ' everywhere' : ''}: ${refused}`;
  if (everywhere && finding.groupKey === undefined) return `cannot ignore ${id} everywhere: this run was written by an older version; run again`;
  return null;
}

function entryOf(finding: Finding, request: IgnoreRequest, source: EntrySource): IgnoreEntry {
  const ruleId = finding.details?.ruleId;
  const rule = typeof ruleId === 'string' ? entryText(ruleId, MAX_IGNORE_RULE) : '';
  return {
    id: request.id,
    scope: request.everywhere ? 'everywhere' : 'page',
    key: request.everywhere ? (finding.groupKey as string) : finding.fingerprint,
    check: finding.source,
    ...(rule === '' ? {} : { rule }),
    route: entryText(finding.route, MAX_IGNORE_ROUTE),
    message: entryText(finding.message, MAX_IGNORE_MESSAGE),
    reason: entryText(source.reason, MAX_IGNORE_REASON),
    addedAt: source.now.toISOString(),
  };
}

/** The entry of each request, or every reason why one of them has none. */
export function entriesFor(requests: readonly IgnoreRequest[], source: EntrySource): { entries: IgnoreEntry[] } | { problems: string[] } {
  if (source.report.run.anonymous === true) {
    return { problems: [`run ${plainLine(source.run)} is a crawl of another site, which reads no ignore file: name a run of this project with --run`] };
  }
  const byId = new Map(source.report.findings.map((f) => [f.id, f]));
  const entries: IgnoreEntry[] = [];
  const problems: string[] = [];
  for (const request of requests) {
    const finding = byId.get(request.id);
    const problem = problemOf(finding, request, source);
    if (problem !== null) problems.push(plainLine(problem));
    else entries.push(entryOf(finding as Finding, request, source));
  }
  return problems.length > 0 ? { problems } : { entries };
}
