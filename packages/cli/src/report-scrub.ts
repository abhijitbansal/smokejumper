/**
 * The secret values a run knows, taken out of every text of its report (D424, D416 8). The request logs and page texts have
 * them replaced as they are saved; a finding, a flow, a judgment or a warning of the same words would still show the value.
 * `buildReport` runs this once the fingerprints and group keys are made, so those do not change, and before it cuts a text.
 *
 * Kept as they are: the routes, which other parts of the report, an ignore entry, a baseline and a comparison find a page by;
 * ids, digests and the words a schema holds; and the run-relative names of files, which are made from a route.
 */
import type { Report } from '@smokejumper/core';

type Scrub = (text: string) => string;

/** The keys whose value names, identifies or links something, wherever they stand in a report. */
const KEPT: ReadonlySet<string> = new Set([
  ...['route', 'newRoutes'],
  ...['id', 'fingerprint', 'groupKey', 'specId', 'flowId', 'digest', 'runName', 'commit'],
  ...['screenshot', 'screenshotFull', 'snapshot', 'trace', 'requestLog', 'specFile', 'relFile', 'file'],
  ...['status', 'severity', 'source', 'verdict', 'kind', 'mode', 'command'],
]);
/** What is kept in the `details` of a finding: the rest is the check's own data, which may hold any text of the page. */
const KEPT_DETAILS: ReadonlySet<string> = new Set(['ruleId', 'flowId']);

/** `value` with every string in it scrubbed but the kept ones; the keys of an object are the tool's own words and stay. */
function deep(value: unknown, scrub: Scrub, key: string, kept: ReadonlySet<string>): unknown {
  if (typeof value === 'string') return kept.has(key) ? value : scrub(value);
  // the items of a list stand under the key of the list
  if (Array.isArray(value)) return value.map((item) => deep(item, scrub, key, kept));
  if (value === null || typeof value !== 'object') return value;
  // a picture of a finding is a file of the run folder, named by `path`
  const inside = key === 'details' ? KEPT_DETAILS : key === 'pictures' ? new Set([...kept, 'path']) : kept;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, deep(item, scrub, name, inside)]));
}

export const scrubFound = (report: Report, scrub: Scrub): Report => deep(report, scrub, '', KEPT) as Report;
