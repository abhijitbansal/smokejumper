import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { DEFAULT_LOGIN_PATHS, matchesExcludeGlobs, resolveSpecUrl, type ChecksConfig, type Flow, type HttpOptions, type Spec } from '@smokejumper/spec';
import { createSkippedPaths, guardDestructiveRequests, isDestructivePath, recordSkippedProbes, SAFETY_STOP_MARK } from './destructive-paths';
import { findingId, fingerprint } from './findings';
import { httpContextOptions, sendAccessTo } from './http-access';
import { agentJudgeReason, saveJudgeInput } from './judge-input';
import { classifyLanding, landingFinding, type LandingProblem } from './landing';
import { refuseGuardedLoad } from './pre-load-probe';
import {
  cropFinding,
  DEFAULT_EXCLUDES,
  MAX_CROPS,
  NAVIGATION_ATTEMPTS,
  duplicateCrossOriginFor,
  suppressionsFor,
} from './page-pass';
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
  /** listener checks only: console, failed-requests, duplicate-requests */
  checks: CheckPlugin[];
  checksConfig?: ChecksConfig;
  storageState?: string;
  /** The auth state to name on a login redirect: see `LandingFindingOptions.signInAgain`. */
  signInAgain?: string;
  /** Paths that count as the login page (landing on one gates the pass); default `DEFAULT_LOGIN_PATHS`. */
  loginPaths?: string[];
  /** Config `http` (D154): headers for the page's origin, basic-auth credentials, the TLS opt-out. */
  http?: HttpOptions;
  /** Config `apiOrigins`, handed to every check. */
  apiOrigins?: string[];
  devServer: boolean;
  links: LinkStatusCache;
  excludes: string[];
  /** The pass carries credentials: see `PagePassInput.guardDestructive`. The flow pass collects no links, so the guard is the browser route and the checks' `isSkippedPath`. */
  guardDestructive?: boolean;
  runDir: string;
  key: string;
  flows: FlowExecutor;
  judge?: Judge;
  /** Save the judge's input when no model verdict is made (`judgeInputs`, D236). */
  captureJudgeInputs?: boolean;
  timeouts?: { navigationMs?: number; networkIdleMs?: number; settleMs?: number };
  onContext?: (context: BrowserContext) => Promise<void>;
}

export interface FlowPassResult {
  page: PageResult;
  findings: RunOutcome['findings'];
  flows: FlowResult[];
  judgments: Judgment[];
  judgeInputs: JudgeInput[];
  warnings: string[];
}

function failedStepIndex(flow: FlowResult): number {
  const failed = flow.steps.find((s) => s.status === 'failed');
  if (failed) return failed.index;
  return flow.expect?.status === 'failed' ? flow.steps.length : 0;
}

function unrunFlow(spec: Spec, flow: Flow, viewport: number, error: string): FlowResult {
  return { specId: spec.id, route: spec.frontmatter.route, flowId: flow.id, viewport, status: 'error', attempts: 0, steps: [], modelCalls: 0, durationMs: 0, error };
}

/** The most stopped paths a flow error names. */
const HINT_PATHS = 5;

/**
 * Said on a failed flow of a signed-in pass that had a request stopped: the guard cannot tell a flow click from a script
 * navigation, so a click on a sign-out link does nothing and the flow's expectation fails with no sign of why.
 */
function safetyHint(stopped: string[]): string {
  const shown = stopped.slice(0, HINT_PATHS).join(', ');
  const more = stopped.length > HINT_PATHS ? ` and ${stopped.length - HINT_PATHS} more` : '';
  return `(signed-in safety did not send a request to ${shown}${more}: a flow cannot sign out of a signed-in run, so a step that clicks a logout or delete link does nothing)`;
}

export async function runFlowPass(input: FlowPassInput): Promise<FlowPassResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const { spec } = input;
  const route = spec.frontmatter.route;
  const url = resolveSpecUrl(input.baseURL, spec.frontmatter.url ?? route);
  const navigationMs = input.timeouts?.navigationMs ?? 30_000;
  const networkIdleMs = input.timeouts?.networkIdleMs ?? NETWORK_IDLE_MS;
  const settleMs = input.timeouts?.settleMs ?? 500;
  const viewport = viewportFor(input.width);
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
    ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
    ...httpContextOptions(input.http),
  });
  try {
    // tracing first: sendAccessTo sets the credentials, and a trace writes the options it starts with out in clear
    await context.tracing.start({ screenshots: true, snapshots: true });
    await sendAccessTo(context, input.http, new URL(url).origin);
    if (guard) await guardDestructiveRequests(context, new URL(url).origin, skippedPaths, { allowNavigationTo: url });
    await input.onContext?.(context);
    let phase = 'load';
    // Each attempt gets its own page and its own check sessions, so a request that failed during a
    // discarded attempt never reaches a check's findings or the request log (D139, as in the page pass).
    const startAttempt = async (): Promise<{
      page: Page;
      recorder: RequestRecorder;
      sessions: Array<{ plugin: CheckPlugin; session: CheckSession }>;
    }> => {
      const attemptPage = await context.newPage();
      const attemptRecorder = recordRequests(attemptPage, () => phase);
      const attemptSessions: Array<{ plugin: CheckPlugin; session: CheckSession }> = input.checks
        .filter((c) => c.listener)
        .map((plugin) => ({
          plugin,
          session: plugin.create({
            route,
            url,
            origin: new URL(url).origin,
            viewport,
            suppressions: suppressionsFor(input.checksConfig, plugin.id),
            devServer: input.devServer,
            phase: () => phase,
            links,
            excludes,
            isSkippedPath,
            ...(input.apiOrigins ? { apiOrigins: input.apiOrigins } : {}),
            ...(duplicateCrossOriginFor(input.checksConfig) ? { duplicateCrossOrigin: true } : {}),
          }),
        }));
      // a check whose setup threw is dropped from this attempt and counted incomplete (D140, D207)
      const ready: Array<{ plugin: CheckPlugin; session: CheckSession }> = [];
      for (const entry of attemptSessions) {
        try {
          await entry.session.setup(attemptPage);
          ready.push(entry);
        } catch (e) {
          noteThrown(entry.plugin.id, 'setup', e);
        }
      }
      return { page: attemptPage, recorder: attemptRecorder, sessions: ready };
    };

    /** Listener checks that threw: the flows page may not be called clean for them (D140). */
    const incomplete = new Set<string>();
    const noteThrown = (checkId: string, phase: string, e: unknown): void => {
      warnings.push(`check ${checkId} failed during ${phase}: ${(e as Error).message.split('\n')[0]}`);
      incomplete.add(checkId);
    };

    let { page, recorder, sessions } = await startAttempt();
    let status: number | null = null;
    let navigated = false;
    let navigationError = '';
    // The flows' start page is this page: it is asked by hand before any load, as in the page pass (F4, D352). A flow's own
    // later navigations are stopped by the executor (a stop on record) and the guard.
    const refused = guard
      ? await refuseGuardedLoad(url, {
          ...(input.http ? { http: input.http } : {}),
          ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
          ownUrl: url,
        })
      : undefined;
    if (refused?.kind === 'unreachable') {
      navigationError = refused.message;
      if (refused.stoppedPath !== undefined) skippedPaths.add(refused.stoppedPath);
    }
    for (let attempt = 1; attempt <= NAVIGATION_ATTEMPTS && !navigated && refused === undefined; attempt++) {
      try {
        status = (await page.goto(url, { waitUntil: 'load', timeout: navigationMs }))?.status() ?? null;
        navigated = true;
        // a page that needed its retry is not clean: say so, the first error is otherwise lost (D207)
        if (navigationError !== '') warnings.push(`navigation to ${url} failed once and succeeded on the retry: ${navigationError}`);
      } catch (e) {
        navigationError = (e as Error).message.split('\n')[0] as string;
        if (attempt < NAVIGATION_ATTEMPTS) {
          // Closing the page cancels a navigation that timed out and is still pending (it would swallow a retry).
          await page.close().catch((closeError: unknown) => {
            warnings.push(`could not close the page before the navigation retry: ${(closeError as Error).message.split('\n')[0]}`);
          });
          ({ page, recorder, sessions } = await startAttempt());
        }
      }
    }
    if (!navigated && refused === undefined) warnings.push(`navigation failed for ${url}: ${navigationError}`);

    // Another origin, or the login page for a spec that signs in: no check or flow runs there (D141).
    const classify = (): LandingProblem | null =>
      classifyLanding(url, page.url(), {
        loginPaths: input.loginPaths ?? DEFAULT_LOGIN_PATHS,
        signedIn: input.storageState !== undefined,
      });
    let landing = navigated ? classify() : null;

    const flows: FlowResult[] = [];
    /**
     * The spec's page again, after the flows (invariants describe it, and the flows may have left the browser on another
     * one). False, with a warning that starts with `skipped`, when the reload fails or lands on the login page or another
     * origin: judging or saving that page would give a wrong verdict (D135, D228).
     */
    const reloadSpecPage = async (skipped: string): Promise<boolean> => {
      try {
        await page.goto(url, { waitUntil: 'load', timeout: navigationMs });
        await page.waitForLoadState('networkidle', { timeout: networkIdleMs }).catch(() => undefined);
        await page.waitForTimeout(settleMs);
        // a flow that signs out sends the reload to the login page; the flows already ran on the right page, so this
        // is a warning, no finding (D135)
        const after = classify();
        if (after === null) return true;
        const landed = new URL(page.url());
        const where = landed.origin === new URL(url).origin ? landed.pathname : `${landed.origin}${landed.pathname}`;
        warnings.push(`${skipped} for ${spec.id}: after the flows the page was sent to ${where} (${after})`);
      } catch (e) {
        // the browser still stands where the flows left it (a login or a confirmation page): judging that page is the F16 failure (D228)
        warnings.push(`${skipped} for ${spec.id}: could not reload ${url} after the flows: ${(e as Error).message.split('\n')[0]}`);
      }
      return false;
    };
    const saveInput = async (reason: JudgeInput['reason']): Promise<void> => {
      // a page on another origin is not the app: nothing is saved there, as the CLI judge sends nothing
      if (new URL(page.url()).origin !== new URL(input.baseURL).origin) return;
      try {
        judgeInputs.push({ specId: spec.id, route, url, viewport: input.width, ...(await saveJudgeInput(page, spec.id, input.runDir)), reason });
      } catch (e) {
        warnings.push(`judge input not saved for ${spec.id}: ${(e as Error).message.split('\n')[0]}`);
      }
    };
    let capturePending = false;
    const judgments: Judgment[] = [];
    const judgeInputs: JudgeInput[] = [];
    if (navigated && landing === null) {
      try {
        await page.waitForLoadState('networkidle', { timeout: networkIdleMs });
      } catch {
        warnings.push(idleWarning(url, networkIdleMs));
      }
      await page.waitForTimeout(settleMs);
      // A script (a client-side auth guard) may send the page on after load, while the pass waited for it to settle.
      landing = classify();
    }

    if (navigated && landing === null) {
      for (const { plugin, session } of sessions) {
        try {
          await session.collect(page);
        } catch (e) {
          noteThrown(plugin.id, 'collect', e);
        }
      }
      for (const flow of spec.frontmatter.flows) {
        flows.push(
          await input.flows.run(page, {
            spec,
            flow,
            baseURL: input.baseURL,
            setPhase: (p) => {
              phase = p;
            },
            runDir: input.runDir,
          }),
        );
      }
      if (input.judge && spec.frontmatter.invariants.length > 0) {
        phase = 'judge';
        if (flows.length === 0 || (await reloadSpecPage('judge skipped'))) {
          // why no model verdict was made, when none was (D236); null when the model judged
          let reason: JudgeInput['reason'] | null = null;
          try {
            const made = await input.judge.judge(page, { spec, runDir: input.runDir, baseURL: input.baseURL });
            judgments.push(...made);
            reason = agentJudgeReason(made);
          } catch (e) {
            if ((e as Error).name === 'CacheError') throw e;
            warnings.push(`judge failed for ${spec.id}: ${(e as Error).message.split('\n')[0]}`);
            reason = 'call failed';
          }
          if (input.captureJudgeInputs && reason !== null) await saveInput(reason);
        }
      } else if (input.captureJudgeInputs && spec.frontmatter.invariants.length > 0) {
        // No judge: the reload and the capture wait until the checks, the evidence and the traces are final, so a
        // no-key run reports the findings it reported before it saved judge inputs (D236)
        capturePending = true;
      }
    }

    const raw: RunOutcome['findings'] = [];
    // A page that did not load, or loaded somewhere else, ran no flow: each flow is an error result, so it
    // never reads as passed or vanishes. The page finding below gates; the flows add none of their own.
    const unrun: FlowResult[] = [];
    if (refused?.kind === 'redirected-offsite') {
      const finding = landingFinding('redirected-offsite', url, refused.landed, { signInAgain: input.signInAgain });
      raw.push({ ...finding, route, url, viewport: input.width, specId: spec.id, evidence: {} });
      unrun.push(...spec.frontmatter.flows.map((flow) => unrunFlow(spec, flow, input.width, `the flow did not run: ${finding.message}`)));
    } else if (!navigated) {
      const message = `Page did not load: ${navigationError}`;
      raw.push({ checkId: 'page', target: 'unreachable', severity: 'high', gating: true, message, details: { kind: 'unreachable' }, route, url, viewport: input.width, specId: spec.id, evidence: {} });
      unrun.push(...spec.frontmatter.flows.map((flow) => unrunFlow(spec, flow, input.width, `the flow did not run: ${message}`)));
    }
    if (landing !== null) {
      const finding = landingFinding(landing, url, page.url(), { signInAgain: input.signInAgain });
      raw.push({ ...finding, route, url, viewport: input.width, specId: spec.id, evidence: {} });
      unrun.push(...spec.frontmatter.flows.map((flow) => unrunFlow(spec, flow, input.width, `the flow did not run: ${finding.message}`)));
    }
    for (const { plugin, session } of landing === null ? sessions : []) {
      try {
        for (const f of await session.evaluate()) {
          raw.push({ ...f, route, url, viewport: input.width, specId: spec.id, evidence: {} });
        }
      } catch (e) {
        noteThrown(plugin.id, 'evaluate', e);
      }
      try {
        warnings.push(...(session.warnings?.() ?? []));
      } catch (e) {
        noteThrown(plugin.id, 'warnings', e);
      }
    }
    const stopped = skippedPaths.list();
    for (const flow of flows) {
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

    const screenshotRel = `screenshots/${input.key}.png`;
    let screenshot: string | undefined;
    if (navigated) {
      try {
        await page.screenshot({ path: join(input.runDir, screenshotRel), timeout: 10_000 });
        screenshot = screenshotRel;
      } catch (e) {
        warnings.push(`screenshot failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    const requestLogRel = `requests/${input.key}.json`;
    const traceRel = `traces/${input.key}.zip`;
    const hasReal = raw.some((r) => r.suppressedBy === undefined);

    let crops = 0;
    const findings: RunOutcome['findings'] = [];
    for (const f of raw) {
      const id = findingId(fingerprint(f.checkId, route, f.target));
      const evidence: Evidence = { requestLog: requestLogRel };
      if (screenshot) evidence.screenshot = screenshot;
      if (navigated && f.selector && f.suppressedBy === undefined && crops < MAX_CROPS) {
        const rel = `screenshots/${id}@${input.width}-flows.png`;
        if (await cropFinding(page, f.selector, join(input.runDir, rel))) {
          evidence.screenshot = rel;
          crops++;
        }
      }
      if (hasReal) evidence.trace = traceRel;
      findings.push({ ...f, evidence });
    }

    await recorder.settle();
    await writeFile(join(input.runDir, requestLogRel), JSON.stringify(recorder.entries, null, 2) + '\n');
    if (hasReal) await context.tracing.stop({ path: join(input.runDir, traceRel) });
    else await context.tracing.stop();

    if (capturePending && (flows.length === 0 || (await reloadSpecPage('judge input not saved')))) await saveInput('no model');

    const result: PageResult = {
      route,
      url,
      viewport: input.width,
      specId: spec.id,
      kind: 'flows',
      status,
      durationMs: Date.now() - started,
      metrics: {},
      requestLog: requestLogRel,
    };
    if (screenshot) result.screenshot = screenshot;
    if (hasReal) result.trace = traceRel;
    if (incomplete.size > 0) result.incomplete = [...incomplete];
    const skipped = skippedPaths.list();
    if (skipped) result.skippedPaths = skipped;
    return { page: result, findings, flows: [...flows, ...unrun], judgments, judgeInputs, warnings };
  } finally {
    await context.close();
  }
}
