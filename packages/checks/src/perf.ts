import type { Page } from 'playwright';
import { DEFAULT_EXCLUDE_QUERY, DEFAULT_PERF, DEV_SERVER_SKIPPED, matchesPathGlobs, parsePerfPattern, PERF_BUDGET_RULES, PERF_RULES, type Suppression } from '@smokejumper/spec';
import { addressPaths, isDestructivePath, redactForIdentity, type CheckContext, type CheckPlugin, type CheckSession, type PerfFindingDetails, type RawFinding } from '@smokejumper/core';
import { evalInPage } from './in-page';
import { auditBudgets, auditImages, auditRequests, auditUnusedJs, slowLoadIssue, slowSuspects, unusedBytes, type AuditOptions, type ImageSample, type PerfIssue, type SecondLoad } from './perf-audits';
import { actsByQuery, loadAgain, maySend, readLoad, type LoadRead } from './perf-load';
import { readVitals, VITALS_INIT_SCRIPT, type VitalsReading } from './vitals-probe';

/** The first `checks.perf.ignore` entry that names the issue's rule and, when it has a glob, matches the resource path. */
function suppressionFor(issue: PerfIssue, suppressions: readonly Suppression[]): Suppression | undefined {
  return suppressions.find((s) => {
    const { rule, glob } = parsePerfPattern(s.pattern);
    if (rule !== issue.ruleId) return false;
    return glob === undefined || (issue.path !== undefined && matchesPathGlobs([glob], issue.path));
  });
}

function toFinding(issue: PerfIssue, ctx: CheckContext): RawFinding {
  const details: PerfFindingDetails = {
    ruleId: issue.ruleId,
    actual: issue.actual,
    threshold: issue.threshold,
    unit: issue.unit,
    ...(issue.url !== undefined ? { url: issue.url } : {}),
    ...(issue.band !== undefined ? { band: issue.band } : {}),
    ...(issue.pending === true ? { pending: true as const } : {}),
    ...(issue.secondMs !== undefined ? { secondMs: issue.secondMs } : {}),
    devServer: ctx.devServer,
  };
  // an audit is advisory; a budget finding gates only when the run asks for it, and a `slow-load` or `slow-request` over
  // the fail limit (`issue.gates`) gates on its own; neither gates on a dev server (D262, D307)
  const isBudget = (PERF_BUDGET_RULES as readonly string[]).includes(issue.ruleId);
  const gatesByRule = isBudget && ctx.perf?.gateBudgets === true;
  const finding: RawFinding = {
    checkId: 'perf',
    severity: issue.severity,
    gating: (gatesByRule || issue.gates === true) && !ctx.devServer,
    message: issue.message,
    target: issue.target,
    ...(issue.selector !== undefined ? { selector: issue.selector } : {}),
    details: { ...details },
  };
  const suppressedBy = suppressionFor(issue, ctx.suppressions);
  if (suppressedBy) finding.suppressedBy = suppressedBy;
  return finding;
}

interface ImageRead {
  images: ImageSample[];
  viewportHeight: number;
  devicePixelRatio: number;
}

/** Runs in the page: every `<img>` that has a source, with the sizes the audits compare. */
function readImages(_arg: null, cssPath: (el: Element) => string): ImageRead {
  const images: ImageSample[] = [];
  for (const img of Array.from(document.images)) {
    const src = (img.currentSrc || img.src).split('#')[0] ?? '';
    if (src === '') continue;
    const rect = img.getBoundingClientRect();
    images.push({
      src,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      top: rect.top + window.scrollY,
      lazy: img.loading === 'lazy',
      selector: cssPath(img),
    });
  }
  return { images, viewportHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio };
}

/** An address as the request log keeps it: no fragment, masked. */
function logged(address: string): string {
  const url = new URL(address);
  url.hash = '';
  return redactForIdentity(url.href);
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? '';
const ruleOrder = (issue: PerfIssue): number => PERF_RULES.indexOf(issue.ruleId);

/**
 * Performance audits, advisory except for two rules, and the budgets of the spec. This session reads the page pass's
 * request log, the images of the page, the load time of the page and, at the widest viewport of a production build, the
 * JavaScript coverage; with an `lcpMs` or `cls` budget it also installs the vitals probe. A budget finding is `medium`
 * and gates only under `perf.gateBudgets`. `slow-load` and `slow-request` over the fail limit gate on their own. Nothing
 * gates on a dev server. With no log it reports nothing and does not throw. A capability that
 * fails (coverage already running, the page unreadable) is a warning: an advisory check must not turn a run into exit
 * 3 (D140).
 */
class PerfSession implements CheckSession {
  private readonly notes: string[] = [];
  private coverageRunning = false;
  private probeInstalled = false;
  private vitals: VitalsReading | null = null;
  private imageRead: ImageRead | null = null;
  private load: LoadRead | null = null;
  private second: SecondLoad | undefined;
  private scripts: Array<{ url: string; sourceLength: number; unused: number }> = [];

  constructor(private readonly ctx: CheckContext) {}

  /** Only an `lcpMs` or `cls` budget needs the vitals observers; the other budgets read the request log. */
  private get needsVitals(): boolean {
    const budgets = this.ctx.perf?.budgets;
    return budgets?.lcpMs !== undefined || budgets?.cls !== undefined;
  }

  async setup(page: Page): Promise<void> {
    if (this.needsVitals) {
      try {
        await page.addInitScript({ content: VITALS_INIT_SCRIPT });
        this.probeInstalled = true;
      } catch (e) {
        this.notes.push(`perf: page metrics could not be read: ${firstLine(e)}`);
      }
    }
    // the JS coverage that `unused-js` reads: a dev server is not asked for it, and `unused-js` is in `DEV_SERVER_SKIPPED`
    if (this.ctx.perf?.widest !== true || this.ctx.devServer) return;
    try {
      await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
      this.coverageRunning = true;
    } catch (e) {
      this.notes.push(`perf: JS coverage unavailable: ${firstLine(e)}`);
    }
  }

  async collect(page: Page): Promise<void> {
    if (this.coverageRunning) await this.collectCoverage(page);
    try {
      this.imageRead = await evalInPage(page, readImages, null);
    } catch (e) {
      this.notes.push(`perf: images could not be read: ${firstLine(e)}`);
    }
    try {
      this.load = await readLoad(page);
    } catch (e) {
      // `needsPage` is false, so a page that cannot be read does not make the pass incomplete: it is a warning (D307)
      this.notes.push(`perf: the load time could not be read: ${firstLine(e)}`);
    }
    if (this.probeInstalled) await this.collectVitals(page);
    // last, so that every read above is of the page as it was when the checks began
    await this.measureAgain(page);
  }

  /** What the audits of the request log read, apart from what the loads of the page add to it. */
  private requestOptions(): AuditOptions {
    return {
      origin: this.ctx.origin,
      apiOrigins: this.ctx.apiOrigins ?? [],
      devServer: this.ctx.devServer,
      thresholds: this.ctx.perf?.thresholds ?? DEFAULT_PERF,
      longRequests: this.ctx.perf?.longRequests ?? [],
    };
  }

  /**
   * A second load of a page that was slow, or that made a slow request it can make again; never on a dev server, not once
   * the run is out of time or the site has stopped it (D451), and not of an address that may change something: one with a
   * sign-out or delete path, or with a parameter of `crawl.excludeQuery`. Nothing here knows a one-time link by its path.
   */
  private async measureAgain(page: Page): Promise<void> {
    const options = this.requestOptions();
    const { slowWarnMs, slowFailMs } = options.thresholds;
    const deadline = this.ctx.perf?.deadline;
    if (this.load === null || this.ctx.devServer) return;
    const excludeQuery = this.ctx.excludeQuery ?? DEFAULT_EXCLUDE_QUERY;
    const suspects = slowSuspects(this.ctx.requests?.() ?? [], options).filter(({ entry }) => maySend(entry.method, entry.url, entry.resourceType, excludeQuery));
    if (this.load.loadMs <= slowWarnMs && suspects.length === 0) return;
    if ((deadline !== undefined && Date.now() >= deadline) || this.ctx.perf?.stopped?.() === true) return;
    // the asked address and the one it landed on, each with the path behind a hash (D452)
    const acts = (address: string): boolean =>
      actsByQuery(address, excludeQuery) || (URL.canParse(address) && addressPaths(new URL(address)).some((path) => isDestructivePath(path)));
    if ([this.ctx.url, this.load.document].some(acts)) return;
    const context = { origins: [options.origin, ...options.apiOrigins], log: this.ctx.requests?.() ?? [] };
    this.second = await loadAgain(page, this.ctx.url, this.load, slowFailMs, excludeQuery, suspects, context);
  }

  /** The LCP and CLS of the page; an `lcpMs` budget with no LCP measured is a warning, not a finding. */
  private async collectVitals(page: Page): Promise<void> {
    try {
      this.vitals = await readVitals(page);
    } catch (e) {
      this.notes.push(`perf: page metrics could not be read: ${firstLine(e)}`);
      return;
    }
    if (this.ctx.perf?.budgets?.lcpMs !== undefined && this.vitals.lcp === null) {
      this.notes.push('perf: no LCP was measured, so the lcpMs budget was not checked');
    }
  }

  /** The unused bytes of every script of the log that coverage saw; inline scripts report the document URL and are not in it. */
  private async collectCoverage(page: Page): Promise<void> {
    this.coverageRunning = false;
    try {
      const scriptUrls = new Set((this.ctx.requests?.() ?? []).filter((e) => e.resourceType === 'script').map((e) => e.url));
      const entries = await page.coverage.stopJSCoverage();
      for (const { url, source, functions } of entries) {
        const redacted = redactForIdentity(url);
        if (source === undefined || !scriptUrls.has(redacted)) continue;
        this.scripts.push({ url: redacted, sourceLength: source.length, unused: unusedBytes(source.length, functions) });
      }
    } catch (e) {
      this.scripts = [];
      this.notes.push(`perf: JS coverage unavailable: ${firstLine(e)}`);
    }
  }

  warnings(): string[] {
    return [...this.notes];
  }

  /** `perf` when the check ran on part of what the page holds (a read that failed leaves a note), so a rule it did not report may have had data. */
  capped(): string[] {
    return this.notes.length > 0 ? ['perf'] : [];
  }

  /**
   * The load time the slow-load audit judged (the lower of two), in whole milliseconds, or null when the page could not give
   * one or the load had not ended (0).
   */
  metrics(): Record<string, number | null> {
    const first = this.load?.loadMs;
    if (first === undefined || !Number.isFinite(first) || first <= 0) return { loadMs: null };
    const second = this.second !== undefined && 'ms' in this.second ? this.second.ms : first;
    return { loadMs: Math.round(Math.min(first, second)) };
  }

  async evaluate(): Promise<RawFinding[]> {
    const log = this.ctx.requests?.() ?? [];
    const thresholds = this.ctx.perf?.thresholds ?? DEFAULT_PERF;
    const load = slowLoadIssue(this.load?.loadMs ?? null, thresholds, this.second);
    // the time of the page's own document is in the load time: once `slow-load` reports the page, it is not reported again
    const reportedPage = load && this.load ? new Set([this.ctx.url, this.load.document].filter(Boolean).map(logged)) : undefined;
    // slow once, under the limit the second time: what held that load up is not failed either
    const inTime = this.second !== undefined && 'ms' in this.second && this.second.ms <= thresholds.slowFailMs;
    // the addresses come from the page: what is no address is left out
    const slowOnce = inTime && this.load ? new Set(this.load.during.map((one) => one.name).filter((address) => URL.canParse(address)).map(logged)) : undefined;
    const again = this.second !== undefined && 'ms' in this.second ? this.second.requests : undefined;
    const issues = auditRequests(log, {
      ...this.requestOptions(),
      ...(reportedPage ? { reportedPage } : {}),
      ...(slowOnce ? { slowOnce } : {}),
      ...(again ? { again } : {}),
    });
    if (this.imageRead) issues.push(...auditImages(this.imageRead.images, log, { origin: this.ctx.origin, ...this.imageRead, thresholds }));
    issues.push(...auditUnusedJs(this.scripts, { origin: this.ctx.origin, apiOrigins: this.ctx.apiOrigins ?? [], thresholds }));
    if (load) issues.push(load);
    const budgets = this.ctx.perf?.budgets;
    if (budgets) {
      issues.push(
        ...auditBudgets(budgets, {
          lcpMs: this.vitals?.lcp ?? null,
          cls: this.vitals?.cls ?? 0,
          transferBytes: log.reduce((sum, e) => sum + (e.transferBytes ?? 0), 0),
          requests: log.length,
        }),
      );
    }
    // the order of `PERF_RULES`, then each audit's own order (the sort is stable)
    return issues.sort((a, b) => ruleOrder(a) - ruleOrder(b)).map((issue) => toFinding(issue, this.ctx));
  }
}

export const perf: CheckPlugin = {
  id: 'perf',
  listener: false,
  // advisory: a read that fails is a warning, and the audits of the request log stand without the page (D292)
  needsPage: false,
  // the audits a dev server is not asked for: the list `auditRequests` skips, which includes `unused-js` (the JS coverage of `setup`)
  rulesOff: (run) => (run.devServer ? [...DEV_SERVER_SKIPPED] : []),
  create: (ctx) => new PerfSession(ctx),
};
