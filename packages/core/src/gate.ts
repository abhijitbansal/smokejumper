/**
 * How strong the gate of a run was (D563): a PASS of a crawl with no spec says much less than one of a run of approved
 * specs. The page, `summary.md` and the box of the terminal say it beside the verdict, in these words.
 */
import { countRun } from './run-counts';
import type { Report } from './types';

export interface GateCounts {
  /** the routes of the run but those it could not check, and all of them; one that redirects as its spec expects is in neither (D571) */
  pagesChecked: number;
  pagesTried: number;
  /** every page of the run redirects as its spec expects */
  onlyRedirects?: true;
  mode: Report['run']['mode'];
  /** the approved specs this run applied; null when the report does not say which specs there were */
  approvedSpecs: number | null;
  /** whether the run read any spec at all, a draft one too */
  anySpec: boolean;
  journeys: number;
  judge: Report['run']['judge'];
  draftFailures?: NonNullable<Report['summary']['draftFailures']>;
}

type Gated = Pick<Report, 'pages' | 'findings' | 'flows'> & {
  run: Pick<Report['run'], 'mode' | 'judge' | 'asked' | 'anonymous' | 'config'>;
  summary: Pick<Report['summary'], 'draftFailures'>;
};

/** A run of another site, or with no config file, reads no spec, so it records none. */
function specsOf({ asked, anonymous, config }: Gated['run']): Pick<GateCounts, 'approvedSpecs' | 'anySpec'> {
  if (asked === undefined) {
    const none = anonymous === true || config?.file === null;
    return { approvedSpecs: none ? 0 : null, anySpec: false };
  }
  return { approvedSpecs: asked.specs.filter((s) => s.status === 'approved' && s.run === 'yes').length, anySpec: asked.specs.length + asked.more > 0 };
}

export function gateCounts(report: Gated): GateCounts {
  const { routes, notChecked, redirected, journeys } = countRun(report);
  const tried = routes - redirected;
  const { draftFailures } = report.summary;
  return {
    pagesChecked: tried - notChecked,
    pagesTried: tried,
    ...(tried === 0 && routes > 0 ? { onlyRedirects: true as const } : {}),
    mode: report.run.mode,
    ...specsOf(report.run),
    journeys: journeys.passed + journeys.failed + journeys.skipped,
    judge: report.run.judge,
    ...(draftFailures === undefined ? {} : { draftFailures }),
  };
}

/** Whether the run looked at a page at all. A run whose every page redirects as its spec expects did what it was asked. */
export function checkedAnyPage(report: Gated): boolean {
  const { pagesChecked, onlyRedirects } = gateCounts(report);
  return pagesChecked > 0 || onlyRedirects === true;
}

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

function specWords({ approvedSpecs, anySpec, mode }: GateCounts): string | null {
  if (approvedSpecs === null) return null;
  if (mode === 'crawl' && !anySpec) return 'no specs (only the built-in checks gate)';
  return plural(approvedSpecs, 'approved spec');
}

function draftWords(failures: GateCounts['draftFailures']): string | null {
  if (failures === undefined) return null;
  const { findings, journeys } = failures;
  const parts = [findings > 0 ? plural(findings, 'finding') : '', journeys > 0 ? plural(journeys, 'journey') : ''].filter((part) => part !== '');
  return `draft specs would fail the run (${parts.join(', ')})`;
}

export const pagesPhrase = ({ pagesChecked, pagesTried, onlyRedirects }: GateCounts): string =>
  onlyRedirects ? 'no pages to check' : pagesTried === 0 ? 'no pages tried' : `${pagesChecked} of ${plural(pagesTried, 'page')} checked`;

/** What the pages were checked against: the specs, the journeys, the judge, and what draft specs would fail. */
export function strengthPhrase(counts: GateCounts): string {
  const { journeys, judge } = counts;
  return [
    specWords(counts),
    journeys === 0 ? 'no user journeys' : plural(journeys, 'user journey'),
    judge === 'off' ? 'judge off' : 'judge on (advisory)',
    draftWords(counts.draftFailures),
  ]
    .filter((part) => part !== null)
    .join(', ');
}

/** The pages come first: they are what the verdict is a verdict of. */
export const gatePhrase = (counts: GateCounts): string => `${pagesPhrase(counts)}, ${strengthPhrase(counts)}`;
