import { createHash } from 'node:crypto';
import { chromium, request as pwRequest, type APIRequestContext, type Browser } from 'playwright';
import {
  matchesPathGlobs,
  routeMatches,
  CHECK_KEYS,
  type ChecksConfig,
  type Spec,
} from '@smokejumper/spec';
import { InfraError } from './errors';
import { createLinkStatusCache } from './link-status';
import { DEFAULT_EXCLUDES, runPagePass } from './page-pass';
import { pageKey } from './page-key';
import type { Evidence, LinkStatusCache, PageResult, RunDeps, RunOutcome, RunPlan } from './types';

interface Job {
  route: string;
  url: string;
  width: number;
  spec?: Spec;
  discover: boolean;
  key: string;
}

function normalizeUrl(raw: string, base?: string): string {
  const u = new URL(raw, base);
  u.hash = '';
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
  return u.href;
}

function specForPath(specs: Spec[], pathname: string): Spec | undefined {
  return (
    specs.find((s) => s.frontmatter.route === pathname) ?? specs.find((s) => routeMatches(s.frontmatter.route, pathname))
  );
}

function specLineFor(spec: Spec, checkId: string, patternUsed: string | undefined): number | undefined {
  if (patternUsed !== undefined && checkId in CHECK_KEYS) {
    const kind = CHECK_KEYS[checkId as keyof ChecksConfig];
    const list = (spec.frontmatter.checks as Record<string, Record<string, Array<{ pattern: string }>> | undefined>)[checkId]?.[kind] ?? [];
    const i = list.findIndex((s) => s.pattern === patternUsed);
    const line = i >= 0 ? spec.lines[`checks.${checkId}.${kind}.${i}`] : undefined;
    if (line !== undefined) return line;
  }
  return spec.lines.route;
}

export async function executeRun(plan: RunPlan, deps: RunDeps): Promise<RunOutcome> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const browser: Browser = deps.browser ?? (await chromium.launch({ headless: true }));
  const caches = new Map<string, Promise<{ api: APIRequestContext; links: LinkStatusCache }>>();
  const pages: PageResult[] = [];
  const findings: RunOutcome['findings'] = [];
  const warnings: string[] = [];
  let budgetExhausted = false;
  const keyOwners = new Map<string, string>();
  // Page keys name evidence files. Several URLs can share one route (a dynamic route), so the first URL
  // keeps the plain key and every other one gets a short hash of its URL, in job-creation order.
  const keyFor = (route: string, url: string, width: number): string => {
    const base = pageKey(route, url, 0).slice(0, -2);
    const owner = keyOwners.get(base);
    if (owner === undefined) keyOwners.set(base, url);
    const unique = owner === undefined || owner === url ? base : `${base}-v${createHash('sha1').update(url).digest('hex').slice(0, 6)}`;
    return `${unique}@${width}`;
  };

  const authFor = (name: string | undefined) => {
    const key = name ?? 'none';
    let p = caches.get(key);
    if (!p) {
      p = (async () => {
        let storageState: string | undefined;
        if (name !== undefined) {
          if (!deps.auth) throw new InfraError(`spec requires auth state "${name}" but no auth provider was given`);
          storageState = await deps.auth.storageStatePath(name);
        }
        const api = await pwRequest.newContext(storageState ? { storageState } : {});
        return { api, links: createLinkStatusCache(api) };
      })();
      caches.set(key, p);
    }
    return p;
  };

  async function runJob(job: Job): Promise<string[]> {
    if (Date.now() >= plan.deadline) {
      budgetExhausted = true;
      pages.push({ route: job.route, url: job.url, viewport: job.width, kind: 'page', status: null, durationMs: 0, metrics: {}, skipped: 'time', ...(job.spec ? { specId: job.spec.id } : {}) });
      return [];
    }
    const authName = job.spec?.frontmatter.auth;
    const { links } = await authFor(authName);
    const storageState = authName !== undefined && deps.auth ? await deps.auth.storageStatePath(authName) : undefined;
    const key = job.key;
    const result = await runPagePass({
      browser,
      route: job.route,
      url: job.url,
      width: job.width,
      checks: deps.checks,
      ...(job.spec ? { checksConfig: job.spec.frontmatter.checks } : {}),
      ...(storageState ? { storageState } : {}),
      devServer: plan.devServer,
      links,
      excludes: plan.excludes,
      runDir: plan.runDir,
      key,
    });
    const page: PageResult = job.spec ? { ...result.page, specId: job.spec.id } : result.page;
    pages.push(page);
    for (const w of result.warnings) warnings.push(`${job.route}@${job.width}: ${w}`);
    for (const f of result.findings) {
      const evidence: Evidence = { ...f.evidence };
      const out = { ...f, evidence } as RunOutcome['findings'][number];
      if (job.spec) {
        out.specId = job.spec.id;
        evidence.specFile = job.spec.relFile;
        const line = specLineFor(job.spec, f.checkId, f.suppressedBy?.pattern);
        if (line !== undefined) evidence.specLine = line;
      }
      findings.push(out);
    }
    return job.discover ? result.links : [];
  }

  async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < items.length; i = next++) await fn(items[i] as T);
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
  }

  try {
    if (plan.mode === 'run') {
      const jobs: Job[] = plan.targets.flatMap((t) =>
        t.viewports.map((width): Job => ({
          route: t.spec.frontmatter.route,
          url: new URL(t.url, plan.baseURL).href,
          width,
          spec: t.spec,
          discover: false,
          key: keyFor(t.spec.frontmatter.route, new URL(t.url, plan.baseURL).href, width),
        })),
      );
      await pool(jobs, plan.concurrency, async (job) => {
        await runJob(job);
      });
    } else {
      const crawl = plan.crawl;
      if (!crawl) throw new InfraError('crawl mode needs plan.crawl');
      const startURL = normalizeUrl(crawl.startURL);
      const origin = new URL(startURL).origin;
      const widest = Math.max(...crawl.viewports);
      const visited = new Set<string>();
      let capped = 0;

      const admit = async (url: string, isStart: boolean): Promise<string | null> => {
        const pathname = new URL(url).pathname;
        const spec = specForPath(plan.specs, pathname);
        const { links } = await authFor(spec?.frontmatter.auth);
        if (matchesPathGlobs([...DEFAULT_EXCLUDES, ...plan.excludes, ...crawl.excludes], pathname)) return null;
        const res = await links.check(url);
        const html = (res.contentType ?? '').toLowerCase().includes('html');
        if (res.status === null || res.status >= 400 || !html) {
          if (isStart) {
            throw new InfraError(
              `cannot crawl ${url}: ${res.status === null ? (res.error ?? 'network error') : `status ${res.status}`}${html || res.status === null ? '' : ' (not HTML)'}`,
            );
          }
          return null;
        }
        const final = normalizeUrl(res.finalUrl ?? url);
        if (new URL(final).origin !== origin) {
          warnings.push(`cross-origin redirect from ${url} to ${final}; not visited`);
          return null;
        }
        if (visited.has(final)) return null;
        if (visited.size >= crawl.maxPages) {
          capped++;
          return null;
        }
        visited.add(final);
        return final;
      };

      let frontier: string[] = [];
      const first = await admit(startURL, true);
      if (first) frontier = [first];
      while (frontier.length > 0) {
        const discovered: string[][] = [];
        const jobs: Job[] = frontier.flatMap((url) => {
          const pathname = new URL(url).pathname;
          const spec = specForPath(plan.specs, pathname);
          return crawl.viewports.map((width): Job => ({
            route: spec ? spec.frontmatter.route : pathname,
            url,
            width,
            ...(spec ? { spec } : {}),
            discover: width === widest,
            key: keyFor(spec ? spec.frontmatter.route : pathname, url, width),
          }));
        });
        await pool(jobs, plan.concurrency, async (job) => {
          discovered.push(await runJob(job));
        });
        const next: string[] = [];
        for (const url of discovered.flat().sort()) {
          const admitted = await admit(url, false);
          if (admitted) next.push(admitted);
        }
        frontier = next;
      }
      if (capped > 0) warnings.push(`crawl stopped at maxPages (${crawl.maxPages}); ${capped} more link(s) not visited`);
    }
  } finally {
    for (const p of caches.values()) {
      try {
        await (await p).api.dispose();
      } catch {
        // creation failed earlier
      }
    }
    if (!deps.browser) await browser.close();
  }

  pages.sort((a, b) => a.url.localeCompare(b.url) || a.viewport - b.viewport);
  return {
    pages,
    findings,
    flows: [],
    judgments: [],
    warnings,
    startedAt,
    durationMs: Date.now() - started,
    budgetExhausted,
  };
}
