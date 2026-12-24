import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { InfraError, redactDeep, redactText, type LighthouseSummary, type PageResult } from '@smokejumper/core';
import { ConfigError } from '@smokejumper/spec';
import { firstLine, plainLine } from './text';

export const LIGHTHOUSE_VERSION = '13.8.0';
export const CDP_PORT_ENV = 'SMOKEJUMPER_BROWSER_CDP_PORT';

type FormFactor = 'mobile' | 'desktop';
type Target = { url: string; route: string; key: string; specId?: string };

/** Resolves to the Lighthouse result (the LHR) of one URL, measured on the browser that listens on `port`. */
export type LighthouseRun = (url: string, opts: { port: number; formFactor: FormFactor }) => Promise<unknown>;

/** Why a route that a spec signs in is not run, after `lighthouse: skipped <route>: `. */
const SKIP_SIGNED_IN = 'its page is signed in, and the requests of a Lighthouse run cannot be kept from a logout or delete path';

/** The two skips that are known before any route runs, each a warning in `report.warnings`. */
export const SKIP_NO_PORT = `lighthouse: skipped: the browser was connected through SMOKEJUMPER_BROWSER_WS and ${CDP_PORT_ENV} is not set`;
export const SKIP_REFUSED = 'lighthouse: skipped: the site refused pages of this run, and a Lighthouse run would load its pages again';
export const SKIP_HTTP = "lighthouse: skipped: http.headers and http.credentials cannot be limited to the app's origin in a Lighthouse run";
export const SKIP_ADDRESS = 'lighthouse: skipped: the address holds a user or password, and a Lighthouse run cannot keep it from a logout or delete path';

const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const MAX_OPPORTUNITIES = 5;
const NOT_INSTALLED = `--lighthouse needs the lighthouse package, which is not installed. Install it with: npm i -D lighthouse@${LIGHTHOUSE_VERSION}`;

/** The version of the Lighthouse that `import('lighthouse')` finds; null when there is none or it does not say. */
export function installedLighthouseVersion(): string | null {
  try {
    const { version } = createRequire(import.meta.url)('lighthouse/package.json') as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    // not installed, or not readable: the import that follows says which
    return null;
  }
}

/** A released 13.x from 13.8.0 on: the versions whose result this file reads. */
function isSupportedLighthouse(version: string): boolean {
  const parts = /^13\.(\d+)\.\d+$/.exec(version);
  return parts !== null && Number(parts[1]) >= 8;
}

/**
 * Imports Lighthouse before any browser starts, so a missing package is an exit 2 and not a run that did its work first.
 * The package is an optional peer (D266): it is imported here and nowhere else. The peer accepts every version, because a
 * range would fail a strict install of a project that has another Lighthouse for its own use (D403); so the range is checked here.
 */
export async function loadLighthouse(
  importer: () => Promise<{ default: unknown }> = () => import('lighthouse'),
  readVersion: () => string | null = installedLighthouseVersion,
): Promise<LighthouseRun> {
  const version = readVersion();
  if (version !== null && !isSupportedLighthouse(version)) {
    throw new InfraError(
      `--lighthouse needs Lighthouse ${LIGHTHOUSE_VERSION} or a later 13.x, and ${firstLine(version)} is installed. Install it with: npm i -D lighthouse@${LIGHTHOUSE_VERSION}`,
    );
  }
  let lighthouse: unknown;
  try {
    lighthouse = (await importer()).default;
  } catch (e) {
    // a package that is installed but cannot load (a Node that is too old for it) must not read as "not installed"
    const { code, message } = e as NodeJS.ErrnoException;
    const missing = code === 'ERR_MODULE_NOT_FOUND' || /Cannot find (package|module)/.test(message);
    throw new InfraError(`${NOT_INSTALLED}${missing ? '' : ` (the import failed: ${firstLine(message)})`}`);
  }
  if (typeof lighthouse !== 'function') throw new InfraError(NOT_INSTALLED);
  const run = lighthouse as (url: string, flags: object, config?: unknown) => Promise<{ lhr?: unknown } | undefined>;
  return async (url, { port, formFactor }) => {
    // mobile is Lighthouse's own default; desktop is its own desktop config
    const config = formFactor === 'desktop' ? ((await import('lighthouse/core/config/desktop-config.js')) as { default: unknown }).default : undefined;
    const result = await run(url, { port, output: 'json', logLevel: 'error', onlyCategories: CATEGORIES }, config);
    if (result?.lhr === undefined) throw new Error('Lighthouse returned no result');
    return result.lhr;
  };
}

/** `SMOKEJUMPER_BROWSER_CDP_PORT`: unset or empty is no port; anything but an integer from 1 to 65535 is a config error. */
export function cdpPortFromEnv(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(port >= 1 && port <= 65535)) throw new ConfigError(`${CDP_PORT_ENV} must be a port number from 1 to 65535`);
  return port;
}

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The saving of an audit in ms: `details.overallSavingsMs`, else the largest of the LCP, FCP and TBT metric savings. */
function savingsMs(audit: Record<string, unknown>): number {
  const overall = numberOrNull(asRecord(audit.details).overallSavingsMs);
  if (overall !== null) return Math.round(overall);
  const metric = asRecord(audit.metricSavings);
  return Math.round(Math.max(0, ...['LCP', 'FCP', 'TBT'].map((name) => numberOrNull(metric[name]) ?? 0)));
}

/** The four category scores (0 to 1, null when Lighthouse gave none) and the five audits with the largest saving. */
export function summarizeLhr(lhr: unknown, report: string, formFactor: FormFactor): LighthouseSummary {
  const root = asRecord(lhr);
  const categories = asRecord(root.categories);
  const score = (id: string): number | null => numberOrNull(asRecord(categories[id]).score);
  const opportunities = Object.entries(asRecord(root.audits))
    .map(([key, value]) => {
      const audit = asRecord(value);
      return { id: typeof audit.id === 'string' ? audit.id : key, title: typeof audit.title === 'string' ? audit.title : key, savingsMs: savingsMs(audit) };
    })
    .filter((o) => o.savingsMs > 0)
    .sort((a, b) => b.savingsMs - a.savingsMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_OPPORTUNITIES);
  return {
    formFactor,
    scores: { performance: score('performance'), accessibility: score('accessibility'), bestPractices: score('best-practices'), seo: score('seo') },
    opportunities,
    report,
  };
}

/** `requests/<key>.json` to `<key>`; undefined when the entry has no request log. */
export function requestKey(requestLog: string | undefined): string | undefined {
  const match = requestLog === undefined ? null : /^requests\/(.+)\.json$/.exec(requestLog);
  return match?.[1];
}

/**
 * One target per distinct URL among the page passes that loaded, in report order. The page entry that gets the result is
 * the narrowest viewport's for mobile and the widest's for desktop; a flow pass and a pass with no request log have none.
 */
export function lighthouseTargets(pages: readonly PageResult[], formFactor: FormFactor): Target[] {
  const byUrl = new Map<string, PageResult & { key: string }>();
  for (const p of pages) {
    const key = requestKey(p.requestLog);
    if (p.kind !== 'page' || p.status === null || p.skipped !== undefined || key === undefined) continue;
    const held = byUrl.get(p.url);
    const better = held === undefined || (formFactor === 'mobile' ? p.viewport < held.viewport : p.viewport > held.viewport);
    if (better) byUrl.set(p.url, { ...p, key });
  }
  return [...byUrl.values()].map((p) => ({ url: p.url, route: p.route, key: p.key, ...(p.specId !== undefined ? { specId: p.specId } : {}) }));
}

export interface RunLighthouseInput {
  run: LighthouseRun;
  port: number;
  targets: Target[];
  formFactor: FormFactor;
  runDir: string;
  deadline: number;
  /** Whether the spec of a route signs in (a saved state). Not asked for the state itself: that may run a setup script. */
  isSignedIn(specId: string | undefined): boolean;
  /** called with the route before its run starts: a run takes 10 to 25 seconds */
  progress?(route: string): void;
}

/**
 * Runs Lighthouse on each target, one after the other, on the browser that listens on `port`. It never rejects: a route
 * that cannot be run is a warning (`lighthouse: ...`) and the next route still runs.
 * A route that a spec signs in is not run (D304). Lighthouse opens its tab in the browser's default context, apart from
 * every context of the page passes and out of reach of their destructive-path guard, so the page it loaded with the
 * session could request a sign-out path (a prefetch of a sign-out link, a script navigation) that the run says it never
 * requested.
 */
export async function runLighthouse(input: RunLighthouseInput): Promise<{ byKey: Map<string, LighthouseSummary>; warnings: string[] }> {
  const byKey = new Map<string, LighthouseSummary>();
  const warnings: string[] = [];
  let late = 0;
  for (const target of input.targets) {
    if (Date.now() >= input.deadline) {
      late += 1;
      continue;
    }
    if (input.isSignedIn(target.specId)) {
      warnings.push(`lighthouse: skipped ${plainLine(redactText(target.route))}: ${SKIP_SIGNED_IN}`);
      continue;
    }
    try {
      input.progress?.(target.route);
      const lhr = redactDeep(await input.run(target.url, { port: input.port, formFactor: input.formFactor }));
      const report = `lighthouse/${target.key}.json`;
      await mkdir(join(input.runDir, 'lighthouse'), { recursive: true });
      await writeFile(join(input.runDir, report), JSON.stringify(lhr));
      byKey.set(target.key, summarizeLhr(lhr, report, input.formFactor));
    } catch (e) {
      warnings.push(`lighthouse: ${plainLine(redactText(target.route))}: ${plainLine(redactText(firstLine((e as Error).message ?? String(e))))}`);
    }
  }
  if (late > 0) warnings.push(`lighthouse: skipped ${late} route(s): the time budget ran out`);
  return { byKey, warnings };
}
