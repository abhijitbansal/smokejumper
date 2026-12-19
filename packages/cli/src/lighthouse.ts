import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, CDPSession } from 'playwright';
import { InfraError, redactDeep, redactText, type LighthouseSummary, type PageResult } from '@smokejumper/core';
import { ConfigError } from '@smokejumper/spec';
import { firstLine, plainLine } from './text';

export const LIGHTHOUSE_VERSION = '13.8.0';
export const CDP_PORT_ENV = 'SMOKEJUMPER_BROWSER_CDP_PORT';

type FormFactor = 'mobile' | 'desktop';
type Target = { url: string; route: string; key: string; specId?: string };

/** Resolves to the Lighthouse result (the LHR) of one URL, measured on the browser that listens on `port`. */
export type LighthouseRun = (url: string, opts: { port: number; formFactor: FormFactor }) => Promise<unknown>;

/** The two skips that are known before any route runs, each a warning in `report.warnings`. */
export const SKIP_NO_PORT = `lighthouse: skipped: the browser was connected through SMOKEJUMPER_BROWSER_WS and ${CDP_PORT_ENV} is not set`;
export const SKIP_HTTP = "lighthouse: skipped: http.headers and http.credentials cannot be limited to the app's origin in a Lighthouse run";

const CATEGORIES =['performance', 'accessibility', 'best-practices', 'seo'];
const MAX_OPPORTUNITIES = 5;
const NOT_INSTALLED = `--lighthouse needs the lighthouse package, which is not installed. Install it with: npm i -D lighthouse@${LIGHTHOUSE_VERSION}`;

/**
 * Imports Lighthouse before any browser starts, so a missing package is an exit 2 and not a run that did its work first.
 * The package is an optional peer (D266): it is imported here and nowhere else.
 */
export async function loadLighthouse(importer: () => Promise<{ default: unknown }> = () => import('lighthouse')): Promise<LighthouseRun> {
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

interface StoredCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

/**
 * The cookies of a Playwright storage-state file, as CDP `Network.CookieParam` values; `reason` is set instead when the
 * state cannot be passed: it holds localStorage, which a default-context tab cannot be given from outside.
 */
async function readSignIn(statePath: string): Promise<{ cookies: object[] } | { reason: string }> {
  const text = await readFile(statePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // JSON.parse errors quote a fragment of the input, which can be a cookie value: the reason names none of it
    return { reason: 'the storage state file is not valid JSON' };
  }
  const state = asRecord(parsed);
  const origins = Array.isArray(state.origins) ? state.origins : [];
  if (origins.some((o) => Array.isArray(asRecord(o).localStorage) && (asRecord(o).localStorage as unknown[]).length > 0)) {
    return { reason: 'it holds localStorage' };
  }
  const stored = (Array.isArray(state.cookies) ? state.cookies : []) as StoredCookie[];
  const cookies = stored.map((c) => ({
    name: c.name,
    value: c.value,
    ...(c.domain !== undefined ? { domain: c.domain } : {}),
    ...(c.path !== undefined ? { path: c.path } : {}),
    ...(typeof c.expires === 'number' && c.expires > 0 ? { expires: c.expires } : {}),
    ...(c.httpOnly !== undefined ? { httpOnly: c.httpOnly } : {}),
    ...(c.secure !== undefined ? { secure: c.secure } : {}),
    ...(c.sameSite !== undefined ? { sameSite: c.sameSite } : {}),
  }));
  return { cookies };
}

export interface RunLighthouseInput {
  run: LighthouseRun;
  browser: Browser;
  port: number;
  targets: Target[];
  formFactor: FormFactor;
  runDir: string;
  deadline: number;
  storageStateFor(specId: string | undefined): Promise<string | undefined>;
  /** called with the route before its run starts: a run takes 10 to 25 seconds */
  progress?(route: string): void;
}

/**
 * Runs Lighthouse on each target, one after the other, on the browser that listens on `port`. It never rejects: a route
 * that cannot be run is a warning (`lighthouse: ...`) and the next route still runs. Lighthouse opens its tab in the
 * browser's default context, apart from every context of the page passes, so a route with sign-in gets its cookies in
 * that context through CDP before its run and loses them after it.
 */
export async function runLighthouse(input: RunLighthouseInput): Promise<{ byKey: Map<string, LighthouseSummary>; warnings: string[] }> {
  const byKey = new Map<string, LighthouseSummary>();
  const warnings: string[] = [];
  let session: CDPSession | undefined;
  const cdp = async (): Promise<CDPSession> => (session ??= await input.browser.newBrowserCDPSession());
  let late = 0;
  for (const target of input.targets) {
    if (Date.now() >= input.deadline) {
      late += 1;
      continue;
    }
    let cookiesSet = false;
    try {
      const skipped = (reason: string): void => {
        warnings.push(`lighthouse: skipped ${plainLine(redactText(target.route))}: its sign-in state could not be passed to Lighthouse (${plainLine(redactText(reason))})`);
      };
      let cookies: object[] = [];
      try {
        const statePath = await input.storageStateFor(target.specId);
        if (statePath !== undefined) {
          const signIn = await readSignIn(statePath);
          if ('reason' in signIn) {
            skipped(signIn.reason);
            continue;
          }
          cookies = signIn.cookies;
        }
        if (cookies.length > 0) {
          cookiesSet = true;
          await (await cdp()).send('Storage.setCookies', { cookies } as never);
        }
      } catch (e) {
        skipped(firstLine((e as Error).message));
        continue;
      }
      input.progress?.(target.route);
      const lhr = redactDeep(await input.run(target.url, { port: input.port, formFactor: input.formFactor }));
      const report = `lighthouse/${target.key}.json`;
      await mkdir(join(input.runDir, 'lighthouse'), { recursive: true });
      await writeFile(join(input.runDir, report), JSON.stringify(lhr));
      byKey.set(target.key, summarizeLhr(lhr, report, input.formFactor));
    } catch (e) {
      warnings.push(`lighthouse: ${plainLine(redactText(target.route))}: ${plainLine(redactText(firstLine((e as Error).message ?? String(e))))}`);
    } finally {
      // the cookies must not outlive the route; a session that is gone has nothing left to clear
      if (cookiesSet) await cdp().then((s) => s.send('Storage.clearCookies'), () => undefined).catch(() => undefined);
    }
  }
  if (late > 0) warnings.push(`lighthouse: skipped ${late} route(s): the time budget ran out`);
  return { byKey, warnings };
}
