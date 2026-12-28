import { chromium, type Browser } from 'playwright';
import { DEFAULT_LOGIN_PATHS, resolveSpecUrl, type Spec } from '@smokejumper/spec';
import { passKey, screenPasses } from './color-scheme';
import { applyRunRules, lookedOf } from './coverage';
import { maskPath } from './destructive-paths';
import { InfraError, RunInterruptedError } from './errors';
import { judgeInputsFromPages } from './judge-pages';
import { lookedAfter, runAfterChecks, type AfterRuns } from './run-after';
import { classifyLanding } from './landing';
import { redirectIntoLeftOut } from './left-out';
import { mergePassWarnings } from './pass-warnings';
import { runJob, runFlowJob, type Job } from './run-jobs';
import { runCrawl } from './run-crawl';
import { settleLinks, settleUnreached } from './run-unreached';
import { pool, PoolFailure } from './run-pool';
import { disposeProbes } from './run-probes';
import { createSession, httpFor, keyFor, recordLeftOutByRedirect, type RunSession } from './run-session';
import type { JudgeInput, RunDeps, RunOutcome, RunPlan } from './types';

type Target = RunPlan['targets'][number];
type PageJob = Job & { target: Target; first: boolean };

/** The page jobs of a run of specs: each target at each of its viewports. */
function specJobs(s: RunSession, plan: RunPlan): PageJob[] {
  return plan.targets.flatMap((t) =>
    screenPasses(t.viewports, t.colorSchemes).map((pass, i): PageJob => ({
      target: t,
      first: i === 0,
      route: t.spec.frontmatter.route,
      url: resolveSpecUrl(plan.baseURL, t.url),
      ...pass,
      spec: t.spec,
      discover: false,
      key: passKey(keyFor(s, t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), pass.width), pass),
    })),
  );
}

/** The narrowest width of a target when it is narrower than `width`, for the judge's second picture (D444). */
function narrowerThan(viewports: number[], width: number): number | undefined {
  const narrowest = Math.min(...viewports);
  return narrowest < width ? narrowest : undefined;
}

/** The flow jobs of a run of specs: each target that has flows, at its flow viewport. */
function specFlowJobs(s: RunSession, plan: RunPlan): Array<{ target: Target; spec: Spec; width: number; key: string; narrowWidth: number | undefined; colorScheme?: 'dark' }> {
  return plan.targets
    .filter((t) => t.spec.frontmatter.flows.length > 0)
    .map((t) => {
      const width = t.flowViewport ?? Math.max(...t.viewports);
      // flows run in the scheme that leads: dark only when light is not asked for
      const scheme = screenPasses([width], t.colorSchemes)[0]?.colorScheme;
      const key = `${passKey(keyFor(s, t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), width), { colorScheme: scheme })}-flows`;
      return { target: t, spec: t.spec, width, key, narrowWidth: narrowerThan(t.viewports, width), ...(scheme ? { colorScheme: scheme } : {}) };
    });
}

const NOTHING_CHECKED = 'every selected page redirects to an excluded path, so nothing was checked';

/** The excluded path that the server sends the page of a target on to, or undefined (D412). */
async function excludedRedirect(s: RunSession, t: Target, globs: string[]): Promise<string | undefined> {
  const url = resolveSpecUrl(s.plan.baseURL, t.url);
  const { auth } = t.spec.frontmatter;
  const http = httpFor(s, url);
  const storageState = auth !== undefined && s.deps.auth ? await s.deps.auth.storageStatePath(auth) : undefined;
  const to = await redirectIntoLeftOut(url, { globs, deadline: s.plan.deadline, ...(http ? { http } : {}), ...(storageState !== undefined ? { storageState } : {}) });
  if (to === undefined) return undefined;
  // a redirect to the login page, and for a spec with `auth` to another path (the expired sign-in, D181), is the finding
  // of a page behind a sign-in, whatever the globs say
  const landing = classifyLanding(url, new URL(to, url).href, { loginPaths: s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: auth !== undefined });
  return landing === null ? to : undefined;
}

interface Redirects {
  /** Whether a redirect leads this target to an excluded page. Asked once, from a job of the pool; no request without `exclude`. */
  leaves(t: Target): Promise<boolean>;
  /** Records what was left out, in the order of the targets, and answers how many targets that is. */
  record(): Promise<number>;
}

function redirectsOf(s: RunSession): Redirects {
  const { leftOut, deadline } = s.plan;
  const asked = new Map<Target, Promise<string | undefined>>();
  return {
    async leaves(t) {
      let answer = asked.get(t);
      if (answer === undefined) {
        // past the deadline nothing is asked: the job records its page as skipped
        if (!leftOut?.length || Date.now() >= deadline) return false;
        asked.set(t, (answer = excludedRedirect(s, t, leftOut)));
      }
      return (await answer) !== undefined;
    },
    async record() {
      let count = 0;
      for (const t of s.plan.targets) {
        const to = await asked.get(t)?.catch(() => undefined);
        if (to === undefined) continue;
        count++;
        recordLeftOutByRedirect(s, maskPath(new URL(resolveSpecUrl(s.plan.baseURL, t.url)).pathname));
        s.warnings.push(`route ${t.spec.frontmatter.route} redirects to the excluded path ${maskPath(to)}; not checked`);
      }
      return count;
    },
  };
}

/** A page job of a run of specs: nothing for a left-out target. The first page that is loaded reads the app's version (D347). */
async function runSpecJob(s: RunSession, redirects: Redirects, job: PageJob): Promise<void> {
  if (await redirects.leaves(job.target)) {
    s.scheduled--;
    s.pageFacts.push({ facts: [] });
    return;
  }
  if (job.first) {
    let readsVersion = true;
    for (const earlier of s.plan.targets.slice(0, s.plan.targets.indexOf(job.target))) {
      if (!(await redirects.leaves(earlier))) {
        readsVersion = false;
        break;
      }
    }
    if (readsVersion) job.readAppVersion = true;
  }
  await runJob(s, job);
}

/**
 * The judge inputs that the page passes hold (D474): with no judge, every spec with invariants; with one, a spec whose
 * flow pass reports that the judge made no verdict. A judge never sees a spec with no flows, so it gets no input then.
 */
async function addPageJudgeInputs(s: RunSession): Promise<void> {
  const { plan, deps } = s;
  const reasonFor = (spec: Spec): JudgeInput['reason'] | undefined => (deps.judge ? s.judgeReasons.get(spec.id) : 'no model');
  const { inputs, warnings } = await judgeInputsFromPages({ targets: plan.targets, pages: s.pages, baseURL: plan.baseURL, runDir: plan.runDir, reasonFor });
  s.judgeInputs.push(...inputs);
  s.warnings.push(...warnings);
}

/** A run of specs: every page job and flow job on the pool, then the judge inputs the page passes hold. */
async function runSpecs(s: RunSession): Promise<void> {
  const { deps, plan } = s;
  const redirects = redirectsOf(s);
  const jobs = specJobs(s, plan);
  const flowJobs = deps.flows ? specFlowJobs(s, plan) : [];
  const work: Array<() => Promise<void>> = [
    ...jobs.map((job) => () => runSpecJob(s, redirects, job)),
    ...flowJobs.map((f) => async () => {
      if (await redirects.leaves(f.target)) s.scheduled--;
      else await runFlowJob(s, f.spec, f.width, f.key, f.narrowWidth, f.colorScheme);
    }),
  ];
  s.scheduled = work.length;
  let redirected = 0;
  try {
    await pool(work, plan.concurrency, (w) => w());
    await settleUnreached(s, true);
  } finally {
    // a run that broke off records what the first try said
    await settleUnreached(s, false);
    redirected = await redirects.record();
  }
  if (deps.captureJudgeInputs) await addPageJudgeInputs(s);
  // every page was redirected or moved on to an excluded one: a run that checked nothing is not a pass
  if (s.pages.length === 0 && redirected + s.movedToLeftOut > 0) throw new InfraError(NOTHING_CHECKED);
}

/** What the run did, from what it collected: sorted, with the warnings merged in their fixed order (D203). */
function buildOutcome(s: RunSession, started: number, startedAt: string, brokeOff: boolean, after: AfterRuns): RunOutcome {
  const { plan, deps, pages, flowResults, judgments, judgeInputs, warnings } = s;
  warnings.push(...mergePassWarnings(s.passWarnings));
  for (const w of [...s.refreshNotes, ...(deps.flows?.warnings?.() ?? []), ...(deps.judge?.warnings?.() ?? [])]) {
    if (!warnings.includes(w)) warnings.push(w);
  }
  if (flowResults.some((f) => f.status === 'skipped-budget') || judgments.some((j) => j.verdict === 'skipped-budget')) {
    s.budgetExhausted = true;
  }
  // at one width light comes first: the judge's picture and the first entry of a page are those of the scheme that leads
  pages.sort((a, b) => a.url.localeCompare(b.url) || a.viewport - b.viewport || a.kind.localeCompare(b.kind) || (a.colorScheme ?? '').localeCompare(b.colorScheme ?? ''));
  flowResults.sort((a, b) => a.route.localeCompare(b.route) || a.flowId.localeCompare(b.flowId));
  judgeInputs.sort((a, b) => a.route.localeCompare(b.route) || a.specId.localeCompare(b.specId) || a.viewport - b.viewport);
  // every path is masked already (when each pass or admission recorded it); a path the safety list skipped is not also "excluded"
  const skippedPaths = [...new Set([...pages.flatMap((p) => p.skippedPaths ?? []), ...s.skippedByAdmission])].sort();
  const excludedPaths = [...s.excludedByAdmission].filter((p) => !skippedPaths.includes(p)).sort();
  const byRedirect = excludedPaths.filter((p) => s.leftOutByRedirect.has(p));
  // what the run did, from the checks it ran and what each leaves out for this run: never derived from the config
  const looked = lookedOf(deps.checks, { devServer: plan.devServer, ...(plan.security ? { security: plan.security } : {}) });
  // a run that broke off has pages it never recorded, so none of its rules can be cleared
  const judged = applyRunRules(deps.checks, brokeOff ? [] : s.pageFacts, s.findings, looked);
  warnings.push(...judged.warnings, ...after.warnings);
  const lookedAt = lookedAfter(judged.looked, after);
  // the route, not the address: the report names no address for it that its pages do not hold already
  const startRoute = pages.find((p) => p.kind === 'page' && p.url === s.startPage)?.route;
  return {
    pages,
    ...(startRoute === undefined ? {} : { startRoute }),
    findings: [...judged.findings, ...after.findings],
    flows: flowResults,
    judgments,
    judgeInputs,
    warnings,
    ...(skippedPaths.length > 0 ? { skippedPaths } : {}),
    ...(excludedPaths.length > 0 ? { excludedPaths } : {}),
    ...(byRedirect.length > 0 ? { leftOutByRedirect: byRedirect } : {}),
    ...(s.queryLinks.size > 0 ? { queryLinks: s.queryLinks.size } : {}),
    ...(plan.mode === 'crawl' && plan.crawl?.auth !== undefined ? { crawlAuth: plan.crawl.auth } : {}),
    ...(plan.mode === 'crawl' && plan.crawl ? { crawl: { maxPages: plan.crawl.maxPages, moreFound: s.refusedByLimit.size } } : {}),
    ...(s.appVersion ? { appVersion: s.appVersion } : {}),
    ...(s.site ? { site: s.site } : {}),
    looked: plan.checksOff?.length ? { ...lookedAt, off: [...plan.checksOff] } : lookedAt,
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
    await settleLinks(s);
  } catch (e) {
    if (!(e instanceof PoolFailure)) throw e;
    crash = e;
  } finally {
    await disposeProbes(s);
    if (!deps.browser) await browser.close();
  }

  // what a check does with the run as a whole and no page (D600)
  const excludes = [...plan.excludes, ...(plan.crawl?.excludes ?? [])];
  const run = { pages: s.pageFacts, excludes, ...(plan.excludeQuery ? { excludeQuery: plan.excludeQuery } : {}), deadline: plan.deadline };
  const after = await runAfterChecks(deps.checks, crash ? null : run);
  const outcome = buildOutcome(s, started, startedAt, crash !== undefined, after);
  if (crash) throw new RunInterruptedError(crash.reason, outcome);
  return outcome;
}
