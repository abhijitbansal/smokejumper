import { chromium, type Browser } from 'playwright';
import { DEFAULT_LOGIN_PATHS, resolveSpecUrl, type Spec } from '@smokejumper/spec';
import { lookedOf } from './coverage';
import { maskPath } from './destructive-paths';
import { InfraError, RunInterruptedError } from './errors';
import { classifyLanding } from './landing';
import { redirectIntoLeftOut } from './left-out';
import { mergePassWarnings } from './pass-warnings';
import { runJob, runFlowJob, type Job } from './run-jobs';
import { runCrawl } from './run-crawl';
import { pool, PoolFailure } from './run-pool';
import { disposeProbes } from './run-probes';
import { createSession, httpFor, keyFor, type RunSession } from './run-session';
import type { RunDeps, RunOutcome, RunPlan } from './types';

/** The page jobs of a run of specs: each target at each of its viewports. */
function specJobs(s: RunSession, plan: RunPlan): Job[] {
  const jobs: Job[] = plan.targets.flatMap((t) =>
    t.viewports.map((width): Job => ({
      route: t.spec.frontmatter.route,
      url: resolveSpecUrl(plan.baseURL, t.url),
      width,
      spec: t.spec,
      discover: false,
      widest: width === Math.max(...t.viewports),
      key: keyFor(s, t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), width),
    })),
  );
  // the first page job scheduled: the first target at its first width
  if (jobs[0]) jobs[0].readAppVersion = true;
  return jobs;
}

/** The flow jobs of a run of specs: each target that has flows, at its flow viewport. */
function specFlowJobs(s: RunSession, plan: RunPlan): Array<{ spec: Spec; width: number; key: string }> {
  return plan.targets
    .filter((t) => t.spec.frontmatter.flows.length > 0)
    .map((t) => {
      const width = t.flowViewport ?? Math.max(...t.viewports);
      return { spec: t.spec, width, key: `${keyFor(s, t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), width)}-flows` };
    });
}

const NOTHING_CHECKED = 'every selected page redirects to an excluded path, so nothing was checked';

/** Whether the server sends the page of a target on to an excluded one; it is then left out, and the run says so (D412). */
async function isRedirectedAway(s: RunSession, t: RunPlan['targets'][number], globs: string[]): Promise<boolean> {
  const url = resolveSpecUrl(s.plan.baseURL, t.url);
  const { auth, route } = t.spec.frontmatter;
  const http = httpFor(s, url);
  const storageState = auth !== undefined && s.deps.auth ? await s.deps.auth.storageStatePath(auth) : undefined;
  const to = await redirectIntoLeftOut(url, { globs, ...(http ? { http } : {}), ...(storageState !== undefined ? { storageState } : {}) });
  // a redirect to the login page is the finding of a page behind a sign-in, whatever the globs say
  if (to === undefined || classifyLanding(url, new URL(to, url).href, { loginPaths: s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: auth !== undefined }) === 'redirected-to-login') return false;
  s.excludedByAdmission.add(maskPath(new URL(url).pathname));
  s.warnings.push(`route ${route} redirects to the excluded path ${maskPath(to)}; not checked`);
  return true;
}

/** The targets of a run without those a redirect leads to an excluded page. One extra request for each, only with `exclude`. */
async function withoutRedirected(s: RunSession): Promise<RunPlan['targets']> {
  const { targets, leftOut } = s.plan;
  if (!leftOut?.length) return targets;
  const kept: RunPlan['targets'] = [];
  for (const t of targets) if (!(await isRedirectedAway(s, t, leftOut))) kept.push(t);
  if (targets.length > 0 && kept.length === 0) throw new InfraError(NOTHING_CHECKED);
  return kept;
}

/**
 * A spec with invariants and no flows has no flow pass, so nothing reloads and judges it. With no model, its
 * judge input is what its widest page pass saw: the same page, no extra browser work (D236). That pass saved a
 * snapshot only when the page landed on the app origin and not on the login page (D232, D141).
 */
function captureSpecJudgeInputs(s: RunSession): void {
  const { plan } = s;
  for (const t of plan.targets) {
    if (t.spec.frontmatter.invariants.length === 0 || t.spec.frontmatter.flows.length > 0 || t.viewports.length === 0) continue;
    const width = Math.max(...t.viewports);
    const url = resolveSpecUrl(plan.baseURL, t.url);
    const seen = s.pages.find((p) => p.kind === 'page' && p.specId === t.spec.id && p.viewport === width && p.url === url);
    if (!seen?.screenshot || !seen.snapshot) continue;
    s.judgeInputs.push({ specId: t.spec.id, route: t.spec.frontmatter.route, url, viewport: width, screenshot: seen.screenshot, snapshot: seen.snapshot, reason: 'no model' });
  }
}

/** A run of specs: every page job and flow job on the pool, then the judge inputs of the specs that no flow pass judges. */
async function runSpecs(s: RunSession): Promise<void> {
  const { deps } = s;
  const plan = { ...s.plan, targets: await withoutRedirected(s) };
  const jobs = specJobs(s, plan);
  const flowJobs = deps.flows ? specFlowJobs(s, plan) : [];
  const work: Array<() => Promise<void>> = [
    ...jobs.map((job) => async () => void (await runJob(s, job))),
    ...flowJobs.map((f) => () => runFlowJob(s, f.spec, f.width, f.key)),
  ];
  s.scheduled = work.length;
  await pool(work, plan.concurrency, (w) => w());
  if (deps.captureJudgeInputs && !deps.judge) captureSpecJudgeInputs(s);
  // every page that was loaded moved on to an excluded one: a run that checked nothing is not a pass
  if (s.pages.length === 0 && s.movedToLeftOut > 0) throw new InfraError(NOTHING_CHECKED);
}

/** What the run did, from what it collected: sorted, with the warnings merged in their fixed order (D203). */
function buildOutcome(s: RunSession, started: number, startedAt: string): RunOutcome {
  const { plan, deps, pages, flowResults, judgments, judgeInputs, warnings } = s;
  warnings.push(...mergePassWarnings(s.passWarnings));
  for (const w of [...s.refreshNotes, ...(deps.flows?.warnings?.() ?? []), ...(deps.judge?.warnings?.() ?? [])]) {
    if (!warnings.includes(w)) warnings.push(w);
  }
  if (flowResults.some((f) => f.status === 'skipped-budget') || judgments.some((j) => j.verdict === 'skipped-budget')) {
    s.budgetExhausted = true;
  }
  pages.sort((a, b) => a.url.localeCompare(b.url) || a.viewport - b.viewport || a.kind.localeCompare(b.kind));
  flowResults.sort((a, b) => a.route.localeCompare(b.route) || a.flowId.localeCompare(b.flowId));
  judgeInputs.sort((a, b) => a.route.localeCompare(b.route) || a.specId.localeCompare(b.specId) || a.viewport - b.viewport);
  // every path is masked already (when each pass or admission recorded it); a path the safety list skipped is not also "excluded"
  const skippedPaths = [...new Set([...pages.flatMap((p) => p.skippedPaths ?? []), ...s.skippedByAdmission])].sort();
  const excludedPaths = [...s.excludedByAdmission].filter((p) => !skippedPaths.includes(p)).sort();
  return {
    pages,
    findings: s.findings,
    flows: flowResults,
    judgments,
    judgeInputs,
    warnings,
    ...(skippedPaths.length > 0 ? { skippedPaths } : {}),
    ...(excludedPaths.length > 0 ? { excludedPaths } : {}),
    ...(plan.mode === 'crawl' && plan.crawl?.auth !== undefined ? { crawlAuth: plan.crawl.auth } : {}),
    ...(plan.mode === 'crawl' && plan.crawl ? { crawl: { maxPages: plan.crawl.maxPages, moreFound: s.refusedByLimit.size } } : {}),
    ...(s.appVersion ? { appVersion: s.appVersion } : {}),
    // what the run did, from the checks it ran and what each leaves out for this run: never derived from the config
    looked: lookedOf(deps.checks, { devServer: plan.devServer, ...(plan.security ? { security: plan.security } : {}) }),
    startedAt,
    durationMs: Date.now() - started,
    budgetExhausted: s.budgetExhausted,
  };
}

export async function executeRun(plan: RunPlan, deps: RunDeps): Promise<RunOutcome> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const browser: Browser = deps.browser ?? (await chromium.launch({ headless: true }));
  const s = createSession(plan, deps, browser);

  let crash: PoolFailure | undefined;
  try {
    if (plan.mode === 'run') await runSpecs(s);
    else await runCrawl(s);
  } catch (e) {
    if (!(e instanceof PoolFailure)) throw e;
    crash = e;
  } finally {
    await disposeProbes(s);
    if (!deps.browser) await browser.close();
  }

  const outcome = buildOutcome(s, started, startedAt);
  if (crash) throw new RunInterruptedError(crash.reason, outcome);
  return outcome;
}
