import { pause } from './pause';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { DEFAULT_LOGIN_PATHS, matchesExcludeGlobs, resolveSpecUrl, type ChecksConfig, type Flow, type HttpOptions, type Screen, type Spec } from '@smokejumper/spec';
import { createSkippedPaths, guardDestructiveRequests, isDestructivePath, namedPaths, recordSkippedProbes, SAFETY_STOP_MARK, stoppedRequestWarning, maskPageAddress } from './destructive-paths';
import { addFindingPictures } from './finding-pictures';
import { httpContextOptions, sendAccessTo } from './http-access';
import { agentJudgeReason, narrowFailure, saveJudgeInput, saveJudgeNarrow } from './judge-input';
import { classifyExpectedLanding, classifyLanding, isExpectedRedirect, landingFinding, type LandingProblem } from './landing';
import { loadDocument } from './load-document';
import { startState, type StartState } from './flow-state';
import { addressKey, pageUrl } from './hash-page';
import { movedToExcluded } from './left-out';
import { refuseGuardedLoad } from './pre-load-probe';
import {
  DEFAULT_EXCLUDES,
  NAVIGATION_ATTEMPTS,
  READ_TIMEOUT_MS,
  duplicateCrossOriginFor,
  saveRecording,
  suppressionsFor,
} from './page-pass';
import { bounded, closeBeforeRetry, isAnonymous, ReadTimeout } from './page-pass-state';
import { recordRequests, type RequestRecorder } from './request-log';
import { NETWORK_IDLE_MS, idleWarning } from './timeouts';
import { viewportFor } from './viewport';
import type {
  CheckPlugin,
  CheckSession,
  Evidence,
  FlowExecutor,
  FlowResult,
  Judge,
  JudgeInput,
  Judgment,
  LinkStatusCache,
  PageResult,
  RunOutcome,
} from './types';

export interface FlowPassInput {
  browser: Browser;
  spec: Spec;
  baseURL: string;
  width: number;
  /** The browser's `prefers-color-scheme` (D572). Absent: light. */
  colorScheme?: 'dark';
  /** The run's screens, as `PagePassInput.screens`. */
  screens?: readonly Screen[];
  /** listener checks only: console, failed-requests, duplicate-requests */
  checks: CheckPlugin[];
  checksConfig?: ChecksConfig;
  storageState?: string;
  /** The auth state to name on a login redirect: see `LandingFindingOptions.signInAgain`. */
  signInAgain?: string;
  /** Paths that count as the login page (landing on one gates the pass); default `DEFAULT_LOGIN_PATHS`. */
  loginPaths?: string[];
  /** As `PagePassInput.redirectsTo` (D571): the flows run where the expected redirect lands, and nothing is measured there. */
  redirectsTo?: string;
  /** Config `http` (D154): headers for the page's origin, basic-auth credentials, the TLS opt-out. */
  http?: HttpOptions;
  /** Config `apiOrigins`, handed to every check. */
  apiOrigins?: string[];
  devServer: boolean;
  links: LinkStatusCache;
  excludes: string[];
  /** `crawl.excludeQuery`, as `PagePassInput.excludeQuery`: the probe by hand also stops before a hash whose query acts. */
  excludeQuery?: string[];
  /** The globs of `exclude` and `--exclude`, as `PagePassInput.leftOut`: no flow runs on a page that moved to one of them. */
  leftOut?: string[];
  /** The pass carries credentials: see `PagePassInput.guardDestructive`. The flow pass collects no links, so the guard is the browser route and the checks' `isSkippedPath`. */
  guardDestructive?: boolean;
  runDir: string;
  key: string;
  /** Applied to the strings of the request log and to the page text kept for the judge as they are saved (`RunDeps.scrubSaved`). */
  scrub?: (text: string) => string;
  flows: FlowExecutor;
  judge?: Judge;
  /** Save the judge's input when no model verdict is made (`judgeInputs`, D236). Only for a spec with no page pass. */
  captureJudgeInputs?: boolean;
  /** The judge's input comes from the spec's page passes (D474): this pass saves none and reports only why the judge made no verdict. */
  judgeFromPages?: boolean;
  /** The narrowest width of the run when it is below `width`: the judge's input then has a picture at it too (D444). */
  narrowWidth?: number;
  /** `readMs` bounds each picture of a finding, as it bounds every read of a page pass. */
  timeouts?: { navigationMs?: number; networkIdleMs?: number; settleMs?: number; readMs?: number };
  onContext?: (context: BrowserContext) => Promise<void>;
}

export interface FlowPassResult {
  page: PageResult;
  findings: RunOutcome['findings'];
  flows: FlowResult[];
  judgments: Judgment[];
  judgeInputs: JudgeInput[];
  /** why the judge of the run made no verdict, for a spec whose input comes from its page passes */
  judgeReason?: JudgeInput['reason'];
  warnings: string[];
  /** The path (masked) of the excluded page that the flows' start page moved to: nothing ran, and nothing else here is to be recorded. */
  movedTo?: string;
}

function failedStepIndex(flow: FlowResult): number {
  const failed = flow.steps.find((s) => s.status === 'failed');
  if (failed) return failed.index;
  return flow.expect?.status === 'failed' ? flow.steps.length : 0;
}

function unrunFlow(spec: Spec, flow: Flow, viewport: number, error: string): FlowResult {
  return { specId: spec.id, route: spec.frontmatter.route, flowId: flow.id, viewport, status: 'error', attempts: 0, steps: [], modelCalls: 0, durationMs: 0, error };
}

/**
 * Said on a failed flow of a signed-in pass that had a request stopped: the guard cannot tell a flow click from a script
 * navigation, so a click on a sign-out link does nothing and the flow's expectation fails with no sign of why.
 */
function safetyHint(stopped: string[]): string {
  return `(${SAFETY_STOP_MARK} ${namedPaths(stopped)}: a flow cannot sign out of a signed-in run, so a step that clicks a logout or delete link does nothing)`;
}

type Sessions = Array<{ plugin: CheckPlugin; session: CheckSession }>;

/** What a flow pass holds from the moment its browser context is open: its inputs and the objects its phases share. */
interface FlowPassEnv {
  input: FlowPassInput;
  spec: Spec;
  route: string;
  url: string;
  started: number;
  warnings: string[];
  navigationMs: number;
  networkIdleMs: number;
  settleMs: number;
  viewport: ReturnType<typeof viewportFor>;
  excludes: string[];
  guard: boolean;
  skippedPaths: ReturnType<typeof createSkippedPaths>;
  /** As `PagePassEnv.stoppedRequests`. */
  stoppedRequests: Set<string>;
  links: LinkStatusCache;
  isSkippedPath: (pathname: string) => boolean;
  context: BrowserContext;
  /** The phase the request log and the checks attribute a request to: `load`, then `flow:<id>:<step>`, then `judge`. */
  phase: { value: string };
  /** Listener checks that threw: the flows page may not be called clean for them (D140). */
  incomplete: Set<string>;
}

/** The flow pass as it goes: the environment, the attempt's page, and what the phases found. */
interface FlowPassState extends FlowPassEnv {
  page: Page;
  recorder: RequestRecorder;
  sessions: Sessions;
  status: number | null;
  navigated: boolean;
  navigationError: string;
  /** The pre-load probe's refusal, when the guard refused the start page. */
  refused: Awaited<ReturnType<typeof refuseGuardedLoad>> | undefined;
  landing: LandingProblem | null;
  /** The page ended on the redirect its spec expects: nothing is measured there (D571). Decided before any flow moves it. */
  sentOn: boolean;
  flows: FlowResult[];
  /** What puts the browser back to how a journey starts; set before the first one. */
  start?: StartState;
  /** The picture of where the flows left the tab, taken before the reset that a judged page needs. */
  leftPicture?: string;
  /** Where the tab stood when the first flow started, and where the last one left it (`PageResult.endedOn`). */
  startedOn?: string;
  endedOn?: string;
  judgments: Judgment[];
  judgeInputs: JudgeInput[];
  judgeReason?: JudgeInput['reason'];
  capturePending: boolean;
  /** A picture of a finding ran out of time: the page was closed and no judge input is read from it. */
  pictureStalled: boolean;
}

/** Everything before the first request: the inputs, the output folders and a browser context. */
async function openFlowPass(input: FlowPassInput): Promise<FlowPassEnv> {
  const started = Date.now();
  const { spec } = input;
  const route = spec.frontmatter.route;
  const url = resolveSpecUrl(input.baseURL, spec.frontmatter.url ?? route);
  const viewport = viewportFor(input.width, input.screens);
  const excludes = [...DEFAULT_EXCLUDES, ...input.excludes];
  const guard = input.guardDestructive === true;
  const skippedPaths = createSkippedPaths();
  const links = recordSkippedProbes(input.links, skippedPaths);
  const isSkippedPath = (pathname: string): boolean => matchesExcludeGlobs(excludes, pathname) || (guard && isDestructivePath(pathname));
  await Promise.all(['screenshots', 'requests', 'traces'].map((d) => mkdir(join(input.runDir, d), { recursive: true })));

  const context = await input.browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.isMobile,
    hasTouch: viewport.isMobile,
    ...(input.colorScheme ? { colorScheme: input.colorScheme } : {}),
    ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
    ...httpContextOptions(input.http),
  });
  return {
    input,
    spec,
    route,
    url,
    started,
    warnings: [],
    navigationMs: input.timeouts?.navigationMs ?? 30_000,
    networkIdleMs: input.timeouts?.networkIdleMs ?? NETWORK_IDLE_MS,
    settleMs: input.timeouts?.settleMs ?? 500,
    viewport,
    excludes,
    guard,
    skippedPaths,
    stoppedRequests: new Set(),
    links,
    isSkippedPath,
    context,
    phase: { value: 'load' },
    incomplete: new Set(),
  };
}

const noteThrown = (env: FlowPassEnv, checkId: string, phase: string, e: unknown): void => {
  env.warnings.push(`check ${checkId} failed during ${phase}: ${(e as Error).message.split('\n')[0]}`);
  env.incomplete.add(checkId);
};

/**
 * Each attempt gets its own page and its own check sessions, so a request that failed during a
 * discarded attempt never reaches a check's findings or the request log (D139, as in the page pass).
 */
async function startAttempt(env: FlowPassEnv): Promise<{ page: Page; recorder: RequestRecorder; sessions: Sessions }> {
  const { input, route, url, context } = env;
  const attemptPage = await context.newPage();
  const attemptRecorder = recordRequests(attemptPage, () => env.phase.value, input.scrub);
  const attemptSessions: Sessions = input.checks
    .filter((c) => c.listener)
    .map((plugin) => ({
      plugin,
      session: plugin.create({
        route,
        url,
        origin: new URL(url).origin,
        viewport: env.viewport,
        suppressions: suppressionsFor(input.checksConfig, plugin.id),
        devServer: input.devServer,
        phase: () => env.phase.value,
        links: env.links,
        excludes: env.excludes,
        isSkippedPath: env.isSkippedPath,
        ...(input.apiOrigins ? { apiOrigins: input.apiOrigins } : {}),
        ...(duplicateCrossOriginFor(input.checksConfig) ? { duplicateCrossOrigin: true } : {}),
        ...(isAnonymous({ ...input, signedInBySpec: input.spec.frontmatter.auth !== undefined }) ? { anonymous: true } : {}),
      }),
    }));
  // a check whose setup threw is dropped from this attempt and counted incomplete (D140, D207)
  const ready: Sessions = [];
  for (const entry of attemptSessions) {
    try {
      await entry.session.setup(attemptPage);
      ready.push(entry);
    } catch (e) {
      noteThrown(env, entry.plugin.id, 'setup', e);
    }
  }
  return { page: attemptPage, recorder: attemptRecorder, sessions: ready };
}

/** The flows' start page is asked by hand before any load, as in the page pass (F4, D352), and loaded, with one retry. */
async function navigate(st: FlowPassState): Promise<void> {
  const { input, url, warnings } = st;
  // The flows' start page is this page: it is asked by hand before any load, as in the page pass (F4, D352). A flow's own
  // later navigations are stopped by the executor (a stop on record) and the guard.
  st.refused = st.guard
    ? await refuseGuardedLoad(url, {
        ...(input.http ? { http: input.http } : {}),
        ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
        ownUrl: url,
        ...(input.excludeQuery ? { excludeQuery: input.excludeQuery } : {}),
      })
    : undefined;
  if (st.refused?.kind === 'unreachable') {
    st.navigationError = st.refused.message;
    if (st.refused.stoppedPath !== undefined) st.skippedPaths.add(st.refused.stoppedPath);
  }
  for (let attempt = 1; attempt <= NAVIGATION_ATTEMPTS && !st.navigated && st.refused === undefined; attempt++) {
    try {
      st.status = (await st.page.goto(url, { waitUntil: 'load', timeout: st.navigationMs }))?.status() ?? null;
      st.navigated = true;
      // a page that needed its retry is not clean: say so, the first error is otherwise lost (D207)
      if (st.navigationError !== '') warnings.push(`navigation to ${url} failed once and succeeded on the retry: ${st.navigationError}`);
    } catch (e) {
      st.navigationError = (e as Error).message.split('\n')[0] as string;
      if (attempt < NAVIGATION_ATTEMPTS) {
        await closeBeforeRetry(st.page, st.input.timeouts?.readMs ?? READ_TIMEOUT_MS, warnings);
        Object.assign(st, await startAttempt(st));
      }
    }
  }
  if (!st.navigated && st.refused === undefined) warnings.push(`navigation failed for ${url}: ${st.navigationError}`);
}

// Another origin, or the login page for a spec that signs in: no check or flow runs there (D141). A spec that expects a
// redirect is held to it instead (D571).
const classify = (st: FlowPassState): LandingProblem | null => {
  const options = { loginPaths: st.input.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: st.input.storageState !== undefined };
  const { redirectsTo } = st.input;
  return redirectsTo === undefined ? classifyLanding(st.url, st.page.url(), options) : classifyExpectedLanding(st.url, st.page.url(), redirectsTo, options);
};

/** The checks' sessions of a page that is measured, or none. */
const measured = (st: FlowPassState): Sessions => (st.sentOn ? [] : st.sessions);

/** Whether the start page is where its spec says it should be sent; an error page there is measured like any other. */
const endedAsExpected = (st: FlowPassState): boolean => {
  const { redirectsTo } = st.input;
  return st.navigated && redirectsTo !== undefined && (st.status ?? 0) < 400 && isExpectedRedirect(st.url, st.page.url(), redirectsTo);
};

/**
 * The spec's page again, after the flows (invariants describe it, and the flows may have left the browser on another
 * one). False, with a warning that starts with `skipped`, when the reload fails or lands on the login page or another
 * origin: judging or saving that page would give a wrong verdict (D135, D228).
 */
async function reloadSpecPage(st: FlowPassState, skipped: string): Promise<boolean> {
  const { page, url, warnings, spec, start } = st;
  try {
    // what the flows left, such as a filled cart or a closed notice, is not what the spec describes
    if (st.flows.length > 0 && start !== undefined && !(await start.back(0, `the page of ${spec.id} that is judged may show what the flows left in the browser`))) {
      warnings.push(`${skipped} for ${spec.id}: ${start.stuck()}`);
      return false;
    }
    await loadDocument(page, url, { waitUntil: 'load', timeout: st.navigationMs });
    await page.waitForLoadState('networkidle', { timeout: st.networkIdleMs }).catch(() => undefined);
    await pause(page, st.settleMs);
    // a flow that signs out sends the reload to the login page; the flows already ran on the right page, so this
    // is a warning, no finding (D135)
    const after = classify(st);
    if (after === null) return true;
    const landed = new URL(page.url());
    const where = landed.origin === new URL(url).origin ? landed.pathname : `${landed.origin}${landed.pathname}`;
    warnings.push(`${skipped} for ${spec.id}: after the flows the page was sent to ${where} (${after})`);
  } catch (e) {
    // the tab is not on the spec's page: after the reset it is on `about:blank`, and with no reset (a saved sign-in) where
    // the flows left it, such as a login or a confirmation page. Judging that is the F16 failure (D228)
    warnings.push(`${skipped} for ${spec.id}: could not reload ${url} after the flows: ${(e as Error).message.split('\n')[0]}`);
  }
  return false;
}

async function saveInput(st: FlowPassState, reason: JudgeInput['reason']): Promise<void> {
  const { input, spec, page } = st;
  // a page on another origin is not the app: nothing is saved there, as the CLI judge sends nothing
  if (new URL(page.url()).origin !== new URL(input.baseURL).origin) return;
  try {
    st.judgeInputs.push({ specId: spec.id, route: st.route, url: st.url, viewport: input.width, ...(await saveJudgeInput(page, spec.id, input.runDir, input.scrub)), reason });
  } catch (e) {
    st.warnings.push(`judge input not saved for ${spec.id}: ${(e as Error).message.split('\n')[0]}`);
  }
}

/** Waits for the page to settle, then looks at where it is again. */
async function settleLanding(st: FlowPassState): Promise<void> {
  try {
    await st.page.waitForLoadState('networkidle', { timeout: st.networkIdleMs });
  } catch {
    st.warnings.push(idleWarning(st.url, st.networkIdleMs));
  }
  await pause(st.page, st.settleMs);
  // A script (a client-side auth guard) may send the page on after load, while the pass waited for it to settle.
  st.landing = classify(st);
}

/** The model's judgment of the spec's invariants, after the flows; a reason is kept when no model verdict was made (D236). */
async function runJudge(st: FlowPassState, judge: Judge): Promise<void> {
  const { input, spec } = st;
  st.phase.value = 'judge';
  if (st.flows.length !== 0) {
    // the reload leaves the page the flows ended on, so it is read now
    st.endedOn = st.page.url();
    // the reset leaves this page, and a reload that gets no answer leaves the tab empty. Not with a saved sign-in, which
    // is not reset, nor of a hash page, whose failed reload has no picture (`takeScreenshot`)
    if (input.storageState === undefined && !st.url.includes('#')) st.leftPicture = await takeScreenshot(st, () => undefined);
    if (!(await reloadSpecPage(st, 'judge skipped'))) return;
  }
  // why no model verdict was made, when none was (D236); null when the model judged
  let reason: JudgeInput['reason'] | null = null;
  try {
    const made = await judge.judge(st.page, { spec, runDir: input.runDir, baseURL: input.baseURL });
    st.judgments.push(...made);
    reason = agentJudgeReason(made);
  } catch (e) {
    if ((e as Error).name === 'CacheError') throw e;
    st.warnings.push(`judge failed for ${spec.id}: ${(e as Error).message.split('\n')[0]}`);
    reason = 'call failed';
  }
  if (reason === null) return;
  if (input.judgeFromPages) st.judgeReason = reason;
  else if (input.captureJudgeInputs) await saveInput(st, reason);
}

/** Tells the checks that listen on that the browser holds another visitor now. */
function forgetVisitor(st: FlowPassState): void {
  for (const { plugin, session } of st.sessions) {
    try {
      session.reset?.();
    } catch (e) {
      noteThrown(st, plugin.id, 'reset', e);
    }
  }
}

/** Each flow of the spec in order; a later one starts with what a new context would hold, not with what was left (D648). */
async function runEachFlow(st: FlowPassState): Promise<void> {
  const { input, spec } = st;
  const ms = input.timeouts?.readMs ?? READ_TIMEOUT_MS;
  const start = startState(st.page, {
    origin: new URL(input.baseURL).origin,
    specId: spec.id,
    storageState: input.storageState,
    ms,
    warn: (message) => st.warnings.push(message),
    wasReset: () => forgetVisitor(st),
  });
  st.start = start;
  await start.remember();
  for (const [index, flow] of spec.frontmatter.flows.entries()) {
    if (index > 0) await start.before(`flow ${flow.id} of ${spec.id} may see what the flow before it left in the browser`);
    const stuck = start.stuck();
    if (stuck !== undefined) {
      st.flows.push(unrunFlow(spec, flow, input.width, `the flow did not run: ${stuck}`));
      continue;
    }
    st.flows.push(
      await input.flows.run(st.page, {
        spec,
        flow,
        baseURL: input.baseURL,
        setPhase: (p) => {
          st.phase.value = p;
        },
        runDir: input.runDir,
        noteSkipped: (route) => st.skippedPaths.add(route),
        ...(input.excludeQuery ? { excludeQuery: input.excludeQuery } : {}),
        restart: () => start.back(index, `the second attempt of flow ${flow.id} of ${spec.id} may see what the first left in the browser`),
      }),
    );
  }
}

/** The checks' collect, then each flow, then the judge (or the wait for it): what runs on a page that loaded where it should. */
async function runFlows(st: FlowPassState): Promise<void> {
  const { input, spec } = st;
  for (const { plugin, session } of measured(st)) {
    try {
      await session.collect(st.page);
    } catch (e) {
      noteThrown(st, plugin.id, 'collect', e);
    }
  }
  st.startedOn = st.page.url();
  await runEachFlow(st);
  if (input.judge && spec.frontmatter.invariants.length > 0) {
    await runJudge(st, input.judge);
  } else if (input.captureJudgeInputs && spec.frontmatter.invariants.length > 0) {
    // No judge: the reload and the capture wait until the checks, the evidence and the traces are final, so a
    // no-key run reports the findings it reported before it saved judge inputs (D236)
    st.capturePending = true;
  }
}

/**
 * A page that did not load, or loaded somewhere else, ran no flow: each flow is an error result, so it
 * never reads as passed or vanishes. The page finding gates; the flows add none of their own.
 */
function pageFindings(st: FlowPassState, raw: RunOutcome['findings']): FlowResult[] {
  const { input, spec, route, url, refused, landing } = st;
  const unrun: FlowResult[] = [];
  const addUnrun = (message: string): void => {
    unrun.push(...spec.frontmatter.flows.map((flow) => unrunFlow(spec, flow, input.width, `the flow did not run: ${message}`)));
  };
  if (refused?.kind === 'redirected-offsite') {
    const finding = landingFinding('redirected-offsite', url, refused.landed, { signInAgain: input.signInAgain, expected: input.redirectsTo });
    raw.push({ ...finding, route, url, viewport: input.width, specId: spec.id, evidence: {} });
    addUnrun(finding.message);
  } else if (!st.navigated) {
    const message = `Page did not load: ${st.navigationError}`;
    raw.push({ checkId: 'page', target: 'unreachable', severity: 'high', gating: true, message, details: { kind: 'unreachable' }, route, url, viewport: input.width, specId: spec.id, evidence: {} });
    addUnrun(message);
  }
  if (landing !== null) {
    const finding = landingFinding(landing, url, st.page.url(), { signInAgain: input.signInAgain, expected: input.redirectsTo });
    raw.push({ ...finding, route, url, viewport: input.width, specId: spec.id, evidence: {} });
    addUnrun(finding.message);
  }
  return unrun;
}

/** What each check found on the page, with its warnings. */
async function checkFindings(st: FlowPassState, raw: RunOutcome['findings']): Promise<void> {
  const { input, spec, route, url } = st;
  for (const { plugin, session } of st.landing === null ? measured(st) : []) {
    try {
      for (const f of await session.evaluate()) {
        raw.push({ ...f, route, url, viewport: input.width, specId: spec.id, evidence: {} });
      }
    } catch (e) {
      noteThrown(st, plugin.id, 'evaluate', e);
    }
    try {
      st.warnings.push(...(session.warnings?.() ?? []));
    } catch (e) {
      noteThrown(st, plugin.id, 'warnings', e);
    }
  }
}

/** A finding for each flow that failed. */
function flowFindings(st: FlowPassState, raw: RunOutcome['findings']): void {
  const { input, spec, route, url } = st;
  const stopped = st.skippedPaths.list();
  for (const flow of st.flows) {
    if (flow.status !== 'failed' && flow.status !== 'error') continue;
    const index = failedStepIndex(flow);
    raw.push({
      checkId: 'flow',
      severity: 'high',
      gating: true,
      message: `Flow "${flow.flowId}" failed: ${flow.error ?? 'unknown error'}${stopped && !flow.error?.includes(SAFETY_STOP_MARK) ? ` ${safetyHint(stopped)}` : ''}`,
      target: `flow:${flow.flowId}:${index}`,
      details: { flowId: flow.flowId, stepIndex: index, attempts: flow.attempts, ...(flow.error ? { error: flow.error } : {}) },
      route,
      url,
      viewport: input.width,
      specId: spec.id,
      evidence: {},
    });
  }
}

/** The evidence of each finding: the request log, the screenshot of the page and the trace. */
function attachEvidence(
  raw: RunOutcome['findings'],
  rels: { screenshot: string | undefined; requestLog: string; trace: string },
  hasReal: boolean,
): RunOutcome['findings'] {
  return raw.map((f) => {
    const evidence: Evidence = { requestLog: rels.requestLog };
    if (rels.screenshot) evidence.screenshot = rels.screenshot;
    if (hasReal) evidence.trace = rels.trace;
    return { ...f, evidence };
  });
}

/**
 * Each finding that names an element gets its own picture (D410), after the request log is written and the trace is
 * stopped. A page that gives no answer is closed, as in a page pass: the picture goes on in it, and nothing may then
 * read a page that still has the marks.
 */
async function addPictures(st: FlowPassState, findings: RunOutcome['findings']): Promise<RunOutcome['findings']> {
  const { input, route, page } = st;
  if (!st.navigated) return findings;
  const readMs = input.timeouts?.readMs ?? READ_TIMEOUT_MS;
  return addFindingPictures(findings, {
    page,
    runDir: input.runDir,
    route,
    width: input.width,
    pass: input.key,
    suffix: '-flows',
    readMs,
    onStall: async () => {
      st.pictureStalled = true;
      st.warnings.push(`a picture of a finding was not taken: the page gave no answer within ${readMs / 1000} s`);
      await bounded(page.close(), readMs).catch(() => undefined);
    },
    warn: (message) => st.warnings.push(message),
  });
}

/** The judge input that waits for the end of the pass, when no model judged (D236). */
async function captureInput(st: FlowPassState): Promise<void> {
  if (!st.capturePending) return;
  if (st.pictureStalled) st.warnings.push(`judge input not saved for ${st.spec.id}: a picture of a finding ran out of time`);
  else if (st.flows.length === 0 || (await reloadSpecPage(st, 'judge input not saved'))) await saveInput(st, 'no model');
}

/**
 * The second picture of the judge's input, at the narrowest width (D444). Last in the pass: the page is resized and
 * loaded again, so nothing it asks for then reaches a finding, and no other picture is taken at that width.
 */
async function captureNarrow(st: FlowPassState): Promise<void> {
  const { input, spec, page } = st;
  const entry = st.judgeInputs[0];
  const width = input.narrowWidth;
  if (entry === undefined || width === undefined) return;
  const skipped = 'narrow judge picture not saved';
  if (st.pictureStalled) {
    st.warnings.push(`${skipped} for ${spec.id}: a picture of a finding ran out of time`);
    return;
  }
  try {
    await page.setViewportSize({ width, height: viewportFor(width, input.screens).height });
    if (!(await reloadSpecPage(st, skipped))) return;
    // as for the wide picture: nothing is saved of a page on another origin
    const screenshot = await saveJudgeNarrow(page, spec.id, input.runDir, new URL(input.baseURL).origin);
    if (screenshot === null) st.warnings.push(`${skipped} for ${spec.id}: the page moved to another origin`);
    else entry.narrow = { viewport: width, screenshot };
  } catch (e) {
    st.warnings.push(`${skipped} for ${spec.id}: ${narrowFailure(e)}`);
  }
}

/**
 * The page a journey left may have only begun to load: its last step is done as soon as what it expects holds. The picture
 * waits as a page pass does (D534). A page that never falls quiet is pictured as it stands: nothing is judged by this wait.
 */
async function settleAfterFlows(st: FlowPassState): Promise<void> {
  if (st.flows.length === 0) return;
  await st.page.waitForLoadState('load', { timeout: st.networkIdleMs }).catch(() => undefined);
  await st.page.waitForLoadState('networkidle', { timeout: st.networkIdleMs }).catch(() => undefined);
  await pause(st.page, st.settleMs);
}

/** The page the flows ended on, masked, as the result records it: none for the page they started on, one of another origin or a `blob:`. */
function otherPageEnded({ flows, startedOn, endedOn }: FlowPassState): string | undefined {
  if (flows.length === 0 || startedOn === undefined || endedOn === undefined) return undefined;
  const [started, ended] = [new URL(pageUrl(startedOn)), new URL(pageUrl(endedOn))];
  const isPage = ended.protocol === started.protocol && ended.origin === started.origin;
  return isPage && addressKey(ended.href) !== addressKey(started.href) ? maskPageAddress(ended.href) : undefined;
}

/**
 * The page's screenshot, relative to the run folder; none when the page did not load, the shot failed (said to `failed`),
 * or the tab is on `about:blank`, where a failed reload of a hash page leaves it (`loadDocument`): that picture would show
 * nothing.
 */
async function takeScreenshot(st: FlowPassState, failed: (message: string) => void = (message) => st.warnings.push(message)): Promise<string | undefined> {
  if (!st.navigated || st.page.url() === 'about:blank') return undefined;
  const rel = `screenshots/${st.input.key}.png`;
  try {
    await st.page.screenshot({ path: join(st.input.runDir, rel), timeout: 10_000 });
    return rel;
  } catch (e) {
    failed(`screenshot failed: ${(e as Error).message.split('\n')[0]}`);
    return undefined;
  }
}

/** The result of a start page that moved to an excluded one (D412), or undefined: no step runs there and no check is read. */
function leftOutResult(st: FlowPassState): FlowPassResult | undefined {
  const { input, spec, route, url } = st;
  if (!st.navigated || !input.leftOut?.length) return undefined;
  const movedTo = movedToExcluded(url, st.page.url(), { globs: input.leftOut, ...(input.loginPaths ? { loginPaths: input.loginPaths } : {}), signedIn: input.storageState !== undefined });
  if (movedTo === undefined) return undefined;
  const page: PageResult = { route, url, viewport: input.width, specId: spec.id, kind: 'flows', status: st.status, durationMs: Date.now() - st.started, metrics: {} };
  return { page, findings: [], flows: [], judgments: [], judgeInputs: [], warnings: st.warnings, movedTo };
}

/** The entry of the flows pass in `report.json`: `files` are those that were saved. */
function flowsPageResult(st: FlowPassState, files: { screenshot: string | undefined; requestLog: string | undefined; trace: string | undefined }): PageResult {
  const { input, spec, route, url } = st;
  const result: PageResult = { route, url, viewport: input.width, specId: spec.id, kind: 'flows', status: st.status, durationMs: Date.now() - st.started, metrics: {} };
  if (files.requestLog) result.requestLog = files.requestLog;
  if (files.screenshot) result.screenshot = files.screenshot;
  const endedOn = otherPageEnded(st);
  if (endedOn !== undefined) result.endedOn = endedOn;
  if (files.trace) result.trace = files.trace;
  if (st.incomplete.size > 0) result.incomplete = [...st.incomplete];
  const skipped = st.skippedPaths.list();
  if (skipped) result.skippedPaths = skipped;
  return result;
}

async function runFlowPhases(st: FlowPassState): Promise<FlowPassResult> {
  const { input } = st;
  // an expected redirect may still be on its way right after load, so only a settled page is judged against it
  st.landing = st.navigated && input.redirectsTo === undefined ? classify(st) : null;
  if (st.navigated && st.landing === null) await settleLanding(st);
  st.sentOn = endedAsExpected(st);
  const leftOut = leftOutResult(st);
  if (leftOut !== undefined) return leftOut;
  if (st.navigated && st.landing === null) await runFlows(st);

  const raw: RunOutcome['findings'] = [];
  const unrun = pageFindings(st, raw);
  await checkFindings(st, raw);
  flowFindings(st, raw);
  const stopped = stoppedRequestWarning(st.stoppedRequests, raw);
  if (stopped !== undefined) st.warnings.push(stopped);

  await settleAfterFlows(st);
  st.endedOn ??= st.page.url();
  const screenshot = (await takeScreenshot(st)) ?? st.leftPicture;
  const requestLogRel = `requests/${input.key}.json`;
  const traceRel = `traces/${input.key}.zip`;
  const hasReal = raw.some((r) => r.suppressedBy === undefined);
  const attached = attachEvidence(raw, { screenshot, requestLog: requestLogRel, trace: traceRel }, hasReal);
  // as in a page pass: a file that cannot be written is a warning, and no finding names it (D452)
  const traceMs = Math.max(input.timeouts?.readMs ?? READ_TIMEOUT_MS, READ_TIMEOUT_MS);
  const recording = { input, recorder: st.recorder, context: st.context, warnings: st.warnings, traceMs };
  const { logSaved, traceSaved } = await saveRecording(recording, { requestLog: requestLogRel, trace: traceRel }, hasReal, undefined, attached);

  const findings = await addPictures(st, attached);
  await captureInput(st);
  await captureNarrow(st);

  const page = flowsPageResult(st, { screenshot, requestLog: logSaved ? requestLogRel : undefined, trace: traceSaved ? traceRel : undefined });
  return { page, findings, flows: [...st.flows, ...unrun], judgments: st.judgments, judgeInputs: st.judgeInputs, ...(st.judgeReason === undefined ? {} : { judgeReason: st.judgeReason }), warnings: st.warnings };
}

export async function runFlowPass(input: FlowPassInput): Promise<FlowPassResult> {
  const env = await openFlowPass(input);
  const { context } = env;
  try {
    // tracing first: sendAccessTo sets the credentials, and a trace writes the options it starts with out in clear
    await context.tracing.start({ screenshots: true, snapshots: true });
    await sendAccessTo(context, input.http, new URL(env.url).origin);
    if (env.guard) await guardDestructiveRequests(context, new URL(env.url).origin, env.skippedPaths, { allowNavigationTo: env.url, stoppedRequests: env.stoppedRequests });
    await input.onContext?.(context);
    const st: FlowPassState = {
      ...env,
      ...(await startAttempt(env)),
      status: null,
      navigated: false,
      navigationError: '',
      refused: undefined,
      landing: null,
      sentOn: false,
      flows: [],
      judgments: [],
      judgeInputs: [],
      capturePending: false,
      pictureStalled: false,
    };
    await navigate(st);
    return await runFlowPhases(st);
  } finally {
    // as in a page pass: a context of a page that is stuck may not close, and the pass then ends without it
    await bounded(context.close(), input.timeouts?.readMs ?? READ_TIMEOUT_MS).catch((e: unknown) => {
      if (!(e instanceof ReadTimeout)) throw e;
    });
  }
}
