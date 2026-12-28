import { darkWords, fingerprint, LOST_SIGN_IN, ranChecks, redirectedAsExpected, REFUSED, UNREAD_LINKS, type Finding, type FlowResult, type Report } from '@smokejumper/core';
import { crashMessage } from './crash';
import { incompleteCauses } from './incomplete';

/** What the marks in `pages[].incomplete` that are no check say; every other entry is a check that did not complete. */
const INCOMPLETE_MARKS: Partial<Record<string, string>> = {
  [REFUSED]: 'the site refused the page, which looks like protection against automated visits, so no check ran on it',
  [UNREAD_LINKS]: 'the links of the start page could not be read, so no other page was looked for',
  [LOST_SIGN_IN]: 'every link of the signed-in crawl was sent to another origin, so no linked page was checked; the sign-in may be lost',
};

/** The checks every page pass runs that can report findings (vitals only measures, so it has no testcase). */
const PAGE_CHECKS: readonly string[] = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links'];

/** The testsuite that holds the crash testcase; a route always starts with `/`, so no route can share the name. */
const CRASH_SUITE = 'smokejumper';

const SKIP_PAGE ='the time budget ran out before this page pass';
const SKIP_REFUSED = 'the site refused this page, so this check did not run';
const SKIP_REDIRECTED = 'this page redirects as its spec expects, so this check did not run';
const SKIP_FLOW: Partial<Record<FlowResult['status'], string>> = {
  'skipped-budget': 'skipped-budget: the model or time budget ran out',
  'skipped-no-model': 'skipped-no-model: a step needs a model and none is configured',
};

interface TestCase {
  name: string;
  /** 0: `<check>@<width>`, 1: `flow:<id>`. */
  group: 0 | 1;
  width: number;
  rank: number;
  /** At least one pass or flow behind this testcase ran (it was not skipped). */
  ran: boolean;
  skip: string | null;
  timeMs: number | null;
  failures: Finding[];
  /** The page behind this testcase never loaded, so the check could not run: an error, not a pass. */
  errors: Finding[];
  /** The check threw while it ran on a page behind this testcase, so it did not complete: an error, not a pass. */
  incomplete: boolean;
  /** The flow behind this testcase never ran (status `error`: its page did not load or landed elsewhere): an error, not a pass. */
  notRun: string | null;
}

// Characters outside XML 1.0's Char production, lone surrogates included (the `u` flag reads a
// valid pair as one code point, so only unpaired halves match the surrogate range).
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

function clean(value: unknown): string {
  return String(value).replace(NOT_XML, '');
}

function xmlText(value: unknown): string {
  return clean(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
}

/** Tab, LF and CR are written as references: an XML parser turns literal ones into spaces in attributes. */
function xmlAttr(value: unknown): string {
  return clean(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;');
}

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/** Plain code-point order, so the output never depends on the locale. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function failureText(f: Finding): string {
  const lines = [f.message, `check: ${f.source}, severity: ${f.severity}, finding: ${f.id}`, `route: ${f.route}`, `url: ${f.url}`];
  lines.push(`viewports: ${f.viewports.join(', ')}${darkWords(f)}`);
  if (f.selector !== undefined) lines.push(`selector: ${f.selector}`);
  if (f.request !== undefined) {
    const r = f.request;
    lines.push(`request: ${r.method} ${r.url}${r.status === undefined ? '' : ` ${r.status}`}${r.failure === undefined ? '' : ` (${r.failure})`}`);
  }
  const evidence = [f.evidence.screenshot, f.evidence.trace, f.evidence.requestLog].filter((e) => e !== undefined);
  if (evidence.length > 0) lines.push(`evidence: ${evidence.join(', ')}`);
  if (f.evidence.specFile !== undefined) lines.push(`spec: ${f.evidence.specFile}${f.evidence.specLine === undefined ? '' : `:${f.evidence.specLine}`}`);
  return lines.join('\n');
}

/** The error of the `run` testcase: the crash of an exit 2 run, the causes of an exit 3 run, else none. */
function runLevelError(report: Report): { type: 'crashed' | 'incomplete'; message: string } | null {
  switch (report.summary.exitCode) {
    case 2: {
      const why = crashMessage(report);
      return { type: 'crashed', message: why === null ? 'run stopped early (see the report warnings)' : `run stopped early: ${why}` };
    }
    case 3:
      return { type: 'incomplete', message: `run did not complete: ${incompleteCauses(report).join('; ')}` };
    default:
      return null;
  }
}

/** The testcases of the run, by route and name; `testcase` makes one on first use. */
interface CaseBook {
  suites: Map<string, Map<string, TestCase>>;
  testcase: (route: string, name: string, init: Pick<TestCase, 'group' | 'width' | 'rank'>) => TestCase;
  checkCase: (route: string, source: string, width: number | null) => TestCase;
}

function createCaseBook(): CaseBook {
  const suites = new Map<string, Map<string, TestCase>>();
  const testcase: CaseBook['testcase'] = (route, name, init) => {
    let cases = suites.get(route);
    if (cases === undefined) suites.set(route, (cases = new Map()));
    let tc = cases.get(name);
    if (tc === undefined) cases.set(name, (tc = { name, ...init, ran: false, skip: null, timeMs: null, failures: [], errors: [], incomplete: false, notRun: null }));
    return tc;
  };
  const checkCase: CaseBook['checkCase'] = (route, source, width) => {
    const rank = PAGE_CHECKS.indexOf(source);
    return testcase(route, width === null ? source : `${source}@${width}`, {
      group: 0,
      width: width ?? -1,
      rank: rank === -1 ? PAGE_CHECKS.length : rank,
    });
  };
  return { suites, testcase, checkCase };
}

/** The checks with testcases in this run: one that the config switched off has none, so it never reads as passed (D580). */
const checksWithCases = (report: Report): readonly string[] => PAGE_CHECKS.filter((check) => !report.run.looked?.off?.includes(check));

/** The testcase of every check at every width a page pass ran at; returns the time of each suite. */
function addPageCases(book: CaseBook, report: Report): Map<string, number> {
  const checks = checksWithCases(report);
  const suiteMs = new Map<string, number>();
  for (const p of report.pages) {
    suiteMs.set(p.route, (suiteMs.get(p.route) ?? 0) + p.durationMs);
    // A check that threw never read as passed, on a flows pass (listener checks) or a page pass.
    for (const check of p.incomplete ?? []) {
      const tc = book.checkCase(p.route, check, p.viewport);
      tc.ran = true;
      tc.incomplete = true;
    }
    if (p.kind !== 'page') continue;
    for (const check of checks) {
      const tc = book.checkCase(p.route, check, p.viewport);
      if (ranChecks(p)) tc.ran = true;
      else tc.skip ??= p.skipped !== undefined ? SKIP_PAGE : redirectedAsExpected(p) ? SKIP_REDIRECTED : SKIP_REFUSED;
    }
    // the redirect the spec asks for is what passed here (D571)
    if (redirectedAsExpected(p)) book.checkCase(p.route, 'redirect', p.viewport).ran = true;
  }
  return suiteMs;
}

/** Why a flow that did not pass failed: its first failed step, else its `expect`, else its error; '' with none of them. */
function flowFailure(f: FlowResult): string {
  const step = f.steps.find((s) => s.error !== undefined);
  if (step !== undefined) return `step ${step.index + 1} "${step.text}": ${step.error}`;
  if (f.expect?.error !== undefined) return `expected "${f.expect.text}": ${f.expect.error}`;
  return f.error ?? '';
}

function addFlowCases(book: CaseBook, report: Report): void {
  const draftFailures = new Map<TestCase, string>();
  for (const f of report.flows) {
    const tc = book.testcase(f.route, `flow:${f.flowId}`, { group: 1, width: -1, rank: 0 });
    tc.timeMs = (tc.timeMs ?? 0) + f.durationMs;
    // A draft's flow never gates, so no finding would fail its testcase: it must not read as passed either (D440).
    if (f.draft === true && (f.status === 'failed' || f.status === 'error')) {
      const why = flowFailure(f);
      if (!draftFailures.has(tc)) draftFailures.set(tc, `draft: failed, does not fail the run${why === '' ? '' : `: ${why}`}`);
      continue;
    }
    const why = f.steps.find((s) => s.reason !== undefined);
    const skip = why?.cause === 'ambiguous' ? 'skipped-ambiguous: a step names more than one element' : SKIP_FLOW[f.status];
    if (skip === undefined) tc.ran = true;
    else tc.skip ??= why === undefined ? skip : `${skip}: step ${why.index + 1} "${why.text}": ${why.reason}`;
    // An `error` flow has no flow finding (D143), so nothing else would stop it reading as passed (D177).
    if (f.status === 'error') tc.notRun ??= `flow ${f.flowId} did not run${f.error === undefined || f.error === '' ? '' : `: ${f.error}`}`;
  }
  // over a pass of the same flow at another width, whichever came first
  for (const [tc, message] of draftFailures) Object.assign(tc, { ran: false, skip: message });
}

// A flow finding's target is `flow:<flowId>:<stepIndex>` (the expect step is steps.length), so
// its fingerprint names the flow it came from.
function flowCaseOf(book: CaseBook, report: Report, finding: Finding): TestCase | null {
  for (const f of report.flows) {
    if (f.route !== finding.route) continue;
    const indexes = new Set([...Array.from({ length: f.steps.length + 1 }, (_, i) => i), ...f.steps.map((s) => s.index)]);
    for (const i of indexes) {
      if (fingerprint('flow', f.route, `flow:${f.flowId}:${i}`, finding.colorSchemes?.[0]) === finding.fingerprint) {
        return book.testcase(f.route, `flow:${f.flowId}`, { group: 1, width: -1, rank: 0 });
      }
    }
  }
  return null;
}

/** Every gating finding becomes a failure, or an error when its page never loaded, in the testcases it belongs to. */
function addFindingCases(book: CaseBook, report: Report): void {
  const checks = checksWithCases(report);
  for (const finding of report.findings) {
    if (!finding.gating) continue;
    const flowCase = finding.source === 'flow' ? flowCaseOf(book, report, finding) : null;
    if (flowCase !== null) {
      flowCase.failures.push(finding);
      continue;
    }
    const widths = finding.viewports.length > 0 ? [...new Set(finding.viewports)] : [null];
    // with no check to carry it, a page error has a testcase of its own
    if (finding.source === 'page' && checks.length > 0) {
      for (const width of widths) {
        for (const check of checks) {
          const tc = book.checkCase(finding.route, check, width);
          tc.errors.push(finding);
          tc.ran = true;
        }
      }
      continue;
    }
    for (const width of widths) {
      const tc = book.checkCase(finding.route, finding.source, width);
      (finding.source === 'page' ? tc.errors : tc.failures).push(finding);
      tc.ran = true;
    }
  }
}

/** The lines of one testcase, and what it adds to the counts of its suite. */
function testcaseLines(tc: TestCase, route: string): { lines: string[]; failed: number; errored: number; skipped: number } {
  const open = `    <testcase name="${xmlAttr(tc.name)}" classname="${xmlAttr(route)}"${tc.timeMs === null ? '' : ` time="${seconds(tc.timeMs)}"`}`;
  if (tc.errors.length === 0 && tc.failures.length === 0 && !tc.incomplete && tc.notRun === null) {
    if (!tc.ran && tc.skip !== null) {
      return { lines: [`${open}>`, `      <skipped message="${xmlAttr(tc.skip)}"/>`, '    </testcase>'], failed: 0, errored: 0, skipped: 1 };
    }
    return { lines: [`${open}/>`], failed: 0, errored: 0, skipped: 0 };
  }
  const isError = tc.errors.length > 0 || tc.incomplete || tc.notRun !== null;
  const lines: string[] = [`${open}>`];
  if (tc.notRun !== null) {
    lines.push(`      <error message="${xmlAttr(tc.notRun)}" type="incomplete">${xmlText(tc.notRun)}</error>`);
  }
  if (tc.incomplete) {
    const id = tc.name.replace(/@\d+$/, '');
    const message = `${INCOMPLETE_MARKS[id] ?? `${id} did not complete: the check threw, or the page stopped answering, while it ran`} (see the report warnings)`;
    lines.push(`      <error message="${xmlAttr(message)}" type="incomplete">${xmlText(message)}</error>`);
  }
  for (const f of tc.errors) {
    lines.push(`      <error message="${xmlAttr(f.message)}" type="${xmlAttr(f.severity)}">${xmlText(failureText(f))}</error>`);
  }
  for (const f of tc.failures) {
    lines.push(`      <failure message="${xmlAttr(f.message)}" type="${xmlAttr(f.severity)}">${xmlText(failureText(f))}</failure>`);
  }
  lines.push('    </testcase>');
  return { lines, failed: isError ? 0 : 1, errored: isError ? 1 : 0, skipped: 0 };
}

interface Counts {
  total: number;
  failed: number;
  errored: number;
  skipped: number;
}

/** The testsuite of one route: its testcases in the order of the reporters, and the counts to add to the run's. */
function suiteXml(route: string, cases: TestCase[], timeMs: number): { lines: string[]; counts: Counts } {
  const counts: Counts = { total: cases.length, failed: 0, errored: 0, skipped: 0 };
  const lines: string[] = [];
  for (const tc of cases) {
    const part = testcaseLines(tc, route);
    counts.failed += part.failed;
    counts.errored += part.errored;
    counts.skipped += part.skipped;
    lines.push(...part.lines);
  }
  return {
    lines: [
      `  <testsuite name="${xmlAttr(route)}" tests="${cases.length}" failures="${counts.failed}" errors="${counts.errored}" skipped="${counts.skipped}" time="${seconds(timeMs)}">`,
      ...lines,
      '  </testsuite>',
    ],
    counts,
  };
}

/** The `run` testcase that carries a crash or an incomplete run, in a suite of its own. */
function runSuiteXml(runError: { type: 'crashed' | 'incomplete'; message: string }): string[] {
  return [
    `  <testsuite name="${CRASH_SUITE}" tests="1" failures="0" errors="1" skipped="0" time="0.000">`,
    `    <testcase name="run" classname="${CRASH_SUITE}">`,
    `      <error message="${xmlAttr(runError.message)}" type="${runError.type}">${xmlText(runError.message)}</error>`,
    '    </testcase>',
    '  </testsuite>',
  ];
}

/**
 * JUnit XML for CI test reporters: one `<testsuite>` per route; in it a `<testcase>` per check
 * and viewport width the route was loaded at (`overflow@375`) and one per flow (`flow:<id>`).
 * Every gating finding is a `<failure>` in the testcase of each width it was seen at (a gating
 * `flow` finding in its flow's testcase), so the failures match the exit code. Flows skipped
 * for the budget or for want of a model, and page passes skipped for time, are `<skipped/>`.
 * So is every check of a page the site refused, and its `refused@<width>` testcase is an `<error>`.
 * A gating `page` finding (the page never loaded) makes every check testcase at its widths an
 * `<error>`: the checks could not run, so none of them may read as passed. So does a check that
 * threw on a page (`incomplete` in the report): its testcase at that width is an `<error>`. A flow
 * with status `error` (it never ran) is an `<error type="incomplete">` in its testcase. A flow of a draft spec that
 * failed, or never ran, is `<skipped/>` with why: it does not fail the run, and it is not a pass.
 * A crashed run (`exitCode` 2) adds a `run` testcase, an `<error type="crashed">` naming the crash,
 * since the pages after it never ran and have no testcase of their own. An incomplete run
 * (`exitCode` 3: skipped work, a check that threw, a flow that needs a model) adds one too, an
 * `<error type="incomplete">` naming the causes, so a CI reporter that gates on JUnit is not green.
 * Non-gating findings (baseline, suppressed, report-only) are left to report.json.
 */
export function renderJunit(report: Report): string {
  const book = createCaseBook();
  const suiteMs = addPageCases(book, report);
  addFlowCases(book, report);
  addFindingCases(book, report);

  const counts: Counts = { total: 0, failed: 0, errored: 0, skipped: 0 };
  const body: string[] = [];
  // A crashed run (exit code 2) never ran the pages after the crash, so they have no testcase to
  // fail: one `run` testcase carries the crash, and CI test reporters never read the suite as green.
  // An incomplete run (exit code 3) has skipped work, which is `<skipped/>`, so one `run` testcase
  // says why the CLI calls the run incomplete. The two exit codes are exclusive: at most one suite.
  const runError = runLevelError(report);
  if (runError !== null) {
    body.push(...runSuiteXml(runError));
    counts.total += 1;
    counts.errored += 1;
  }
  for (const route of [...book.suites.keys()].sort(byText)) {
    const cases = [...(book.suites.get(route) as Map<string, TestCase>).values()].sort(
      (a, b) => a.group - b.group || a.width - b.width || a.rank - b.rank || byText(a.name, b.name),
    );
    const suite = suiteXml(route, cases, suiteMs.get(route) ?? 0);
    counts.total += suite.counts.total;
    counts.failed += suite.counts.failed;
    counts.errored += suite.counts.errored;
    counts.skipped += suite.counts.skipped;
    body.push(...suite.lines);
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="smokejumper" tests="${counts.total}" failures="${counts.failed}" errors="${counts.errored}" skipped="${counts.skipped}" time="${seconds(report.run.durationMs)}">`,
    ...body,
    '</testsuites>',
    '',
  ].join('\n');
}
