import { resolveSpecUrl, CHECK_KEYS, DEFAULT_PERF, redirectTargetFor, type ChecksConfig, type Spec } from '@smokejumper/spec';
import { warnOnce } from './crawl-refusals';
import { maskPath } from './destructive-paths';
import { runFlowPass, type FlowPassInput, type FlowPassResult } from './flow-pass';
import { hasAnswered, lostPage, withNote, type PassLinks } from './run-unreached';
import { runPagePass, type PagePassInput, type PagePassResult } from './page-pass';
import { redactText } from './redact';
import { authFor, byHandState, passWithRefresh } from './run-probes';
import { REFUSED, UNREAD_LINKS, type PassWarning } from './pass-warnings';
import { noteCheck, noteNotLoaded, stoppedByRefusals } from './refusal';
import { turnedAway } from './turned-away';
import { lacksSignIn, withoutWithheld } from './withheld';
import { redirectPlace } from './landing';
import { passLabel, reportProgress, startPass, type PassId } from './run-progress';
import { addressWithPassword, httpFor, recordLeftOutByRedirect, sendsAccessTo, type RunSession } from './run-session';
import type { Evidence, LinkStatusCache, PageResult, RunDeps, RunOutcome } from './types';

export interface Job {
  route: string;
  url: string;
  width: number;
  /** A dark pass (D572). */
  colorScheme?: 'dark';
  /** A dark pass of a page that is checked in light too: its checks run, and nothing is measured. */
  beside?: true;
  spec?: Spec;
  discover: boolean;
  /** the widest viewport of this page: only the JavaScript coverage of `unused-js` runs only there; the other audits and the budgets run at every viewport */
  widest: boolean;
  key: string;
  /** Set on exactly one job of a run, the first one scheduled: its page pass reads the app's version (D347). */
  readAppVersion?: boolean;
  /** Set on the job of a crawl's start page that reads its links: without them the crawl looks for no other page. */
  startsCrawl?: boolean;
}

const BUDGET_TARGET = /^budget:(.+)$/;

/** The checks that measure time: a dark pass beside a light one does not run them (D572). */
const TIMING_CHECKS: ReadonlySet<string> = new Set(['vitals', 'perf']);

/**
 * The spec line a finding's evidence points at: the suppression that matched it, else (a budget finding, target
 * `budget:<key>`) the line of that budget, else the route.
 */
function specLineFor(spec: Spec, checkId: string, patternUsed: string | undefined, target: string): number | undefined {
  if (patternUsed !== undefined && checkId in CHECK_KEYS) {
    const kind = CHECK_KEYS[checkId as keyof ChecksConfig];
    const list = (spec.frontmatter.checks as Record<string, Record<string, Array<{ pattern: string }>> | undefined>)[checkId]?.[kind] ?? [];
    const i = list.findIndex((s) => s.pattern === patternUsed);
    const line = i >= 0 ? spec.lines[`checks.${checkId}.${kind}.${i}`] : undefined;
    if (line !== undefined) return line;
  }
  const budgetKey = checkId === 'perf' ? BUDGET_TARGET.exec(target)?.[1] : undefined;
  const budgetLine = budgetKey === undefined ? undefined : spec.lines[`budgets.${budgetKey}`];
  return budgetLine ?? spec.lines.route;
}

/**
 * `links` for one pass: once the site has stopped the run (D451), a pass that is still open asks for no further link, and
 * `unasked` is told.
 */
const untilStopped = (s: RunSession, links: LinkStatusCache, unasked: () => void): LinkStatusCache => ({
  check: (url) => {
    if (!stoppedByRefusals(s.refusals)) return links.check(url);
    unasked();
    return Promise.resolve({ status: null, method: 'HEAD', skipped: true });
  },
});

/** What `redirectsTo` of the spec expects of a visit with this sign-in, as an option of its pass (D571). */
function expectedOf(spec: Spec | undefined, auth: string | undefined): { redirectsTo?: string } {
  const redirectsTo = redirectTargetFor(spec?.frontmatter.redirectsTo, auth);
  return redirectsTo === undefined ? {} : { redirectsTo };
}

/** The options of the page pass of a job, for the given sign-in state. */
function pagePassInput(s: RunSession, job: Job, links: LinkStatusCache, signInAgain: string | undefined, state: string | undefined): PagePassInput {
  const { plan, deps } = s;
  return {
    ...(signInAgain !== undefined ? { signInAgain } : {}),
    ...(lacksSignIn(plan, job.url) ? { signedOut: job.url === s.startPage ? ('check' as const) : ('leave' as const) } : {}),
    ...(plan.crawl?.signIns && job.spec?.frontmatter.auth === undefined ? { crawlSignIns: plan.crawl.signIns } : {}),
    browser: s.browser,
    route: job.route,
    url: job.url,
    // the pass reads it only for a password (D455), which in a crawl is in the start URL and not in the base address
    baseURL: addressWithPassword(plan) ?? plan.baseURL,
    width: job.width,
    ...(plan.screens ? { screens: plan.screens } : {}),
    ...(job.colorScheme ? { colorScheme: job.colorScheme } : {}),
    checks: job.beside ? deps.checks.filter((c) => !TIMING_CHECKS.has(c.id)) : deps.checks,
    ...(job.spec ? { checksConfig: job.spec.frontmatter.checks } : {}),
    ...(state ? { storageState: state } : {}),
    ...(plan.loginPaths ? { loginPaths: plan.loginPaths } : {}),
    ...(httpFor(s, job.url) ? { http: httpFor(s, job.url) } : {}),
    ...(plan.apiOrigins ? { apiOrigins: plan.apiOrigins } : {}),
    ...(s.movedFrom.size > 0 ? { linkOrigins: [...s.movedFrom] } : {}),
    crawl: plan.mode === 'crawl',
    turnedAway: (url) => turnedAway(s, url),
    ...expectedOf(job.spec, job.spec?.frontmatter.auth ?? plan.crawl?.auth),
    // the crawl's own sign-in does not turn on "redirected elsewhere": a single-page app's client redirect is not a failure
    ...(plan.mode === 'crawl' ? { signedInBySpec: job.spec?.frontmatter.auth !== undefined } : {}),
    fullPage: plan.capture?.fullPage === true,
    ...(plan.capture?.hide === undefined ? {} : { hide: plan.capture.hide }),
    runWidths: plan.crawl?.viewports ?? plan.targets.flatMap((t) => t.viewports),
    ...(job.readAppVersion === true ? { readAppVersion: true } : {}),
    perf: {
      thresholds: plan.perf?.thresholds ?? DEFAULT_PERF,
      widest: job.widest,
      ...(job.spec?.frontmatter.budgets ? { budgets: job.spec.frontmatter.budgets } : {}),
      ...(plan.perf?.gateBudgets === true ? { gateBudgets: true } : {}),
      ...(plan.perf?.longRequests ? { longRequests: plan.perf.longRequests } : {}),
      deadline: plan.deadline,
      stopped: () => stoppedByRefusals(s.refusals),
    },
    ...(plan.security ? { security: plan.security } : {}),
    ...(plan.a11y ? { a11y: plan.a11y } : {}),
    devServer: plan.devServer,
    links,
    // a pass with a saved sign-in, or one that sends http access, never requests a logout or delete path
    ...(state !== undefined || sendsAccessTo(s, job.url) ? { guardDestructive: true } : {}),
    // a page a crawl found was asked by hand at admission, with these credentials; a spec page was not (F4, D352)
    ...(plan.mode === 'crawl' && job.spec === undefined ? { preLoadProbe: false } : {}),
    excludes: plan.excludes,
    ...(plan.excludeQuery ? { excludeQuery: plan.excludeQuery } : {}),
    ...(plan.leftOut?.length ? { leftOut: plan.leftOut } : {}),
    runDir: plan.runDir,
    key: job.key,
    ...(s.deps.scrubSaved ? { scrub: s.deps.scrubSaved } : {}),
  };
}

/** The check that probes the links of a page. */
const LINK_CHECK = 'broken-links';

/**
 * One page pass of a job. A link that it could not ask about because the run had stopped leaves `broken-links` unfinished
 * on its page: no report may call those links clean, and no comparison may call them fixed.
 */
async function pageAttempt(s: RunSession, job: Job, cache: LinkStatusCache, signInAgain: string | undefined, state: string | undefined): Promise<PagePassResult> {
  let unasked = false;
  const links = untilStopped(s, withoutWithheld(s.plan, cache), () => {
    unasked = true;
  });
  const result = await runPagePass(pagePassInput(s, job, links, signInAgain, state));
  const incomplete = result.page.incomplete ?? [];
  if (!unasked || incomplete.includes(LINK_CHECK)) return result;
  return { ...result, page: { ...result.page, incomplete: [...incomplete, LINK_CHECK] } };
}

/**
 * A page that a script moved to an excluded one has no page entry and no finding (D412): a comparison must read its
 * route as not checked, never as clean. `warning` says what that means for the pass.
 */
function recordLeftOut(s: RunSession, url: string, warning: PassWarning): void {
  s.movedToLeftOut++;
  recordLeftOutByRedirect(s, maskPath(new URL(url).pathname));
  s.passWarnings.push(warning);
}

const isRefused = (result: PagePassResult): boolean => result.page.incomplete?.includes(REFUSED) === true;

/**
 * A crawl that could not read the links of its start page is incomplete, never a pass: its page lists `links` in
 * `incomplete`. Not when the page did not load or landed elsewhere and gates for that, which fails the run already.
 */
function withStartLinks(s: RunSession, job: Job, result: PagePassResult, page: PageResult): PageResult {
  // a refused page says `refused`, and the run says it once
  if (job.startsCrawl !== true || result.linksUnread !== true || isRefused(result)) return page;
  const gates = job.spec?.frontmatter.status !== 'draft' && result.findings.some((f) => f.checkId === 'page' && f.gating);
  if (gates) return page;
  const message = 'the links of the start page could not be read, so no other page was looked for and the crawl is incomplete';
  s.passWarnings.push({ route: job.route, kind: 'page', width: job.width, message });
  return { ...page, incomplete: [...(page.incomplete ?? []), UNREAD_LINKS] };
}

/**
 * The pass that reads the start page's links moved to an excluded page, so it was dropped: each size of the start page
 * that was kept is incomplete, as for links that could not be read. Asked after the round, when every size is in. With no
 * size kept, the crawl checked nothing and says so itself.
 */
export function markDroppedStartLinks(s: RunSession): void {
  const dropped = s.droppedStartLinks;
  if (dropped === undefined) return;
  const kept = s.pages.filter((p) => p.url === dropped.url && p.skipped === undefined);
  if (kept.length === 0) return;
  for (const page of kept) page.incomplete = [...(page.incomplete ?? []), UNREAD_LINKS];
  const message = 'the start page moved to an excluded path at the size that reads its links, so no other page was looked for and the crawl is incomplete';
  s.passWarnings.push({ route: dropped.route, kind: 'page', width: dropped.width, message });
}

/** What a page pass found goes into the run: its page, the app version it read, its warnings and its findings. */
function recordPage(s: RunSession, job: Job, result: PagePassResult): void {
  if (result.movedTo !== undefined) {
    s.pageFacts.push({ facts: [] });
    recordLeftOut(s, job.url, { route: job.route, kind: 'page', width: job.width, message: `the page moves to the excluded path ${result.movedTo}; not checked` });
    if (job.startsCrawl === true) s.droppedStartLinks = { route: job.route, url: job.url, width: job.width };
    return;
  }
  if (result.needsSignIn !== undefined) {
    s.pageFacts.push({ facts: [] });
    const message = `landed on ${result.needsSignIn} instead of ${redirectPlace(job.url)}: it needs the sign-in that this run does not have; not checked`;
    s.passWarnings.push({ route: job.route, kind: 'page', width: job.width, message });
    return;
  }
  const scheme = job.colorScheme ? { colorScheme: job.colorScheme } : {};
  const page: PageResult = { ...result.page, ...scheme, ...(job.spec ? { specId: job.spec.id } : {}) };
  s.pages.push(withStartLinks(s, job, result, page));
  if (job.readAppVersion === true && result.appVersion) s.appVersion = result.appVersion;
  if (job.readAppVersion === true && result.site) s.site = result.site;
  s.pageFacts.push({ facts: result.runFacts ?? [], ...(result.page.capped ? { capped: result.page.capped } : {}), ...scheme });
  for (const message of result.warnings) s.passWarnings.push({ route: job.route, kind: 'page', width: job.width, message });
  for (const f of result.findings) {
    const evidence: Evidence = { ...f.evidence };
    const out = { ...f, ...scheme, evidence } as RunOutcome['findings'][number];
    if (job.spec) {
      out.specId = job.spec.id;
      evidence.specFile = job.spec.relFile;
      const line = specLineFor(job.spec, f.checkId, f.suppressedBy?.pattern, f.target);
      if (line !== undefined) evidence.specLine = line;
    }
    s.findings.push(out);
  }
}

/** `links` are the page's same-origin links when the job discovers; `guarded` is true when the pass carried credentials. */
export async function runJob(s: RunSession, job: Job): Promise<PassLinks> {
  const { plan, deps } = s;
  // after three refusals no further page is loaded (D451)
  if (stoppedByRefusals(s.refusals)) {
    noteNotLoaded(s.refusals, job.url);
    s.scheduled--;
    return { links: [], guarded: false };
  }
  const id: PassId = { label: passLabel(s, job), route: job.route, url: redactText(job.url), width: job.width, kind: 'page' };
  if (Date.now() >= plan.deadline) {
    s.budgetExhausted = true;
    s.pages.push({ route: job.route, url: job.url, viewport: job.width, kind: 'page', status: null, durationMs: 0, metrics: {}, skipped: 'time', ...(job.colorScheme ? { colorScheme: job.colorScheme } : {}), ...(job.spec ? { specId: job.spec.id } : {}) });
    s.pageFacts.push({ facts: [] });
    reportProgress(s, id, 'skipped');
    return { links: [], guarded: false };
  }
  startPass(s, id);
  const openedAt = Date.now();
  const authName = job.spec?.frontmatter.auth ?? plan.crawl?.auth;
  const { links: cache } = await authFor(s, authName);
  const storageState = authName !== undefined && deps.auth ? await deps.auth.storageStatePath(authName) : undefined;
  const signInAgain = byHandState(s, authName);
  const attempt = (): Promise<PagePassResult> => passWithRefresh(s, authName, job.route, storageState, (state) => pageAttempt(s, job, cache, signInAgain, state));
  const setupMs = Date.now() - openedAt;
  const guarded = storageState !== undefined || sendsAccessTo(s, job.url);
  const record = (result: PagePassResult, tookMs: number): PassLinks => {
    recordPagePass(s, job, result);
    reportProgress(s, id, { findings: result.findings, warnings: result.warnings, elapsedMs: setupMs + tookMs });
    return { links: job.discover ? result.links : [], guarded };
  };
  return recordOrWait(s, job.url, attempt, record);
}

/** What a page pass gives the run: whether the site refused it, what it found, and the paths a crawl left out on it. */
function recordPagePass(s: RunSession, job: Job, result: PagePassResult): void {
  noteCheck(s.refusals, isRefused(result) ? result.page.status : undefined);
  recordPage(s, job, result);
  // a link an exclude glob dropped never reaches admission: a crawl names it here (D304)
  if (job.discover) for (const p of result.excludedPaths ?? []) s.excludedByAdmission.add(p);
  // once for the run, and no link is named: a link of a page is page text, and these are long
  if (job.discover && result.longLinks === true) warnOnce(s, 'links of more than 8,000 characters were not followed');
}

/** Runs a pass and records it, or keeps it for `settleUnreached` when its page was not reached; it has no links until then. */
async function recordOrWait<R extends PagePassResult | FlowPassResult>(s: RunSession, url: string, attempt: () => Promise<R>, record: (result: R, tookMs: number) => PassLinks): Promise<PassLinks> {
  const timed = async (): Promise<{ result: R; tookMs: number }> => {
    const from = Date.now();
    const result = await attempt();
    return { result, tookMs: Date.now() - from };
  };
  const first = await timed();
  const error = lostPage(first.result);
  if (error === null) return record(first.result, first.tookMs);
  s.unreached.push({
    url,
    error,
    at: Date.now(),
    record: () => record(first.result, first.tookMs),
    again: async () => {
      const { result, tookMs } = await timed();
      return { status: hasAnswered(result) ? result.page.status : null, record: (note) => record(withNote(result, note), first.tookMs + tookMs) };
    },
  });
  return { links: [], guarded: false };
}

/** The options of the flow pass of a spec at a width, for the given sign-in state. */
function flowPassInput(s: RunSession, spec: Spec, width: number, key: string, url: string, links: LinkStatusCache, signInAgain: string | undefined, state: string | undefined): FlowPassInput {
  const { plan, deps } = s;
  return {
    ...(signInAgain !== undefined ? { signInAgain } : {}),
    browser: s.browser,
    spec,
    baseURL: plan.baseURL,
    width,
    ...(plan.screens ? { screens: plan.screens } : {}),
    checks: deps.checks.filter((c) => c.listener),
    checksConfig: spec.frontmatter.checks,
    ...(state ? { storageState: state } : {}),
    ...(plan.loginPaths ? { loginPaths: plan.loginPaths } : {}),
    ...(httpFor(s, url) ? { http: httpFor(s, url) } : {}),
    ...(plan.apiOrigins ? { apiOrigins: plan.apiOrigins } : {}),
    devServer: plan.devServer,
    links,
    ...(state !== undefined || sendsAccessTo(s, url) ? { guardDestructive: true } : {}),
    excludes: plan.excludes,
    ...(plan.excludeQuery ? { excludeQuery: plan.excludeQuery } : {}),
    ...(plan.leftOut?.length ? { leftOut: plan.leftOut } : {}),
    runDir: plan.runDir,
    key,
    flows: deps.flows as NonNullable<RunDeps['flows']>,
    ...(deps.judge ? { judge: deps.judge } : {}),
    ...judgeInputOptions(s, spec),
    ...(deps.scrubSaved ? { scrub: deps.scrubSaved } : {}),
  };
}

/** Where the judge input of a spec comes from: its page passes (D474), else the flow pass saves its own. */
function judgeInputOptions(s: RunSession, spec: Spec): Pick<FlowPassInput, 'captureJudgeInputs' | 'judgeFromPages'> {
  if (!s.deps.captureJudgeInputs) return {};
  return s.plan.targets.some((t) => t.spec.id === spec.id && t.viewports.length > 0) ? { judgeFromPages: true } : { captureJudgeInputs: true };
}

/** What a flow pass found goes into the run: its page, flows, judgments, warnings and findings. */
function recordFlows(s: RunSession, spec: Spec, width: number, result: FlowPassResult, colorScheme: 'dark' | undefined): void {
  const route = spec.frontmatter.route;
  if (result.movedTo !== undefined) {
    recordLeftOut(s, result.page.url, { route, kind: 'flows', width, message: `the page moves to the excluded path ${result.movedTo}; its flows did not run` });
    return;
  }
  const scheme = colorScheme ? { colorScheme } : {};
  s.pages.push({ ...result.page, ...scheme });
  s.flowResults.push(...result.flows);
  s.judgments.push(...result.judgments);
  s.judgeInputs.push(...result.judgeInputs);
  if (result.judgeReason !== undefined) s.judgeReasons.set(spec.id, result.judgeReason);
  for (const message of result.warnings) s.passWarnings.push({ route, kind: 'flows', width, message });
  for (const f of result.findings) {
    const evidence: Evidence = { ...f.evidence, specFile: spec.relFile };
    const line = specLineFor(spec, f.checkId, f.suppressedBy?.pattern, f.target);
    if (line !== undefined) evidence.specLine = line;
    s.findings.push({ ...f, ...scheme, evidence });
  }
}

export async function runFlowJob(s: RunSession, spec: Spec, width: number, key: string, narrowWidth?: number, colorScheme?: 'dark'): Promise<void> {
  const { plan, deps } = s;
  const route = spec.frontmatter.route;
  const url = resolveSpecUrl(plan.baseURL, spec.frontmatter.url ?? route);
  const id: PassId = { label: `${route}@${width}:flows`, route, url: redactText(url), width, kind: 'flows' };
  if (Date.now() >= plan.deadline) {
    s.budgetExhausted = true;
    s.pages.push({ route, url, viewport: width, specId: spec.id, kind: 'flows', status: null, durationMs: 0, metrics: {}, skipped: 'time', ...(colorScheme ? { colorScheme } : {}) });
    reportProgress(s, id, 'skipped');
    return;
  }
  startPass(s, id);
  const openedAt = Date.now();
  const authName = spec.frontmatter.auth;
  const { links } = await authFor(s, authName);
  const storageState = authName !== undefined && deps.auth ? await deps.auth.storageStatePath(authName) : undefined;
  const signInAgain = byHandState(s, authName);
  const attempt = (): Promise<FlowPassResult> => passWithRefresh(s, authName, route, storageState, (state) =>
    runFlowPass({ ...flowPassInput(s, spec, width, key, url, links, signInAgain, state), ...expectedOf(spec, authName), ...(narrowWidth !== undefined ? { narrowWidth } : {}), ...(colorScheme ? { colorScheme } : {}) }),
  );
  const setupMs = Date.now() - openedAt;
  await recordOrWait(s, url, attempt, (result, tookMs) => {
    recordFlows(s, spec, width, result, colorScheme);
    reportProgress(s, id, { findings: result.findings, warnings: result.warnings, elapsedMs: setupMs + tookMs });
    return { links: [], guarded: false };
  });
}
