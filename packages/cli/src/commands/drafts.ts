import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { draftSpec, type DraftSpecResult, type ModelClient } from '@smokejumper/ai';
import { DEFAULT_EXCLUDES, hasHttpAccess, isDestructivePath, type ReportDraft } from '@smokejumper/core';
import { matchesExcludeGlobs, parseSpec, resolveSpecUrl, specFileName, specFingerprint, type ResolvedConfig } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { fitProposals, leftOutLine } from './plan-ingest-flows';
import { draftText, todayUtc, type DraftWho } from './plan-write';
import { shellQuote } from './review-pack';
import { writeRunFiles } from './run-files';
import type { RefreshItem } from './spec-refresh-plan';
import { PROPOSALS_FILE, proposalsFileOf, proposalsText } from './spec-refresh-write';
import {
  DESTRUCTIVE_WITH_ACCESS,
  OFF_ORIGIN_ERROR,
  REDIRECT_CHAIN_NOT_FOLLOWED,
  REDIRECTS_INTO_DESTRUCTIVE,
  REDIRECTS_INTO_EXCLUDED,
  visit,
} from './page-data';

/**
 * The URL a draft visits for a new route. The impact step reports a route as the browser sees it, with
 * the Next.js `basePath` in front (D149), and `--base-url` may already end in that path, so a route that
 * starts with baseURL's path is resolved against the origin alone. Any other route follows `resolveSpecUrl`
 * (D120), which puts baseURL's path in front. A route that only shares the first letters (`/docsify`)
 * does not count as starting with the path.
 */
export function draftUrl(baseURL: string, route: string): string {
  return carriesBasePath(baseURL, route) ? resolveSpecUrl(new URL(baseURL).origin, route) : resolveSpecUrl(baseURL, route);
}

/**
 * Whether `route` starts with the path of `baseURL` (`/docs/about` under `https://host/docs`), as a whole segment.
 * A query or fragment on the route is not part of its path: `/docs?tab=1` is the base path itself (D230).
 */
function carriesBasePath(baseURL: string, route: string): boolean {
  const prefix = new URL(baseURL).pathname.replace(/\/+$/, '');
  const path = route.split(/[?#]/, 1)[0] as string;
  return prefix !== '' && (path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * The `url` a draft carries so that its run URL is the URL it was drafted at. An approved draft is run with the same
 * baseURL, and a run puts the path of baseURL in front of a spec's `url` or route (D120): the route `/docs/about`
 * (the browser route, D149) under `https://host/docs` would be run at `/docs/docs/about`. The route stays as it is, so
 * impact still selects the spec for a change to its page, and the `url` is the rest of the route after the base path
 * (the home route `/docs` gives `/`). A route that does not carry the base path needs none.
 */
export function draftSpecUrl(baseURL: string, route: string): string | undefined {
  if (!carriesBasePath(baseURL, route)) return undefined;
  const prefix = new URL(baseURL).pathname.replace(/\/+$/, '');
  const rest = route.slice(prefix.length);
  return rest.startsWith('/') ? rest : `/${rest}`; // the base path alone, or with a query, is the root of the app
}

/**
 * The text of one file of `<run>/drafts/`. A user copies it into the specs folder, so it is a spec file smokejumper wrote: it
 * has the legend and the `from:` marks (D351). Pure. `who` names the model of the planner call; without it a mark reads "the
 * planner model", and a skeleton names nobody.
 */
export function runDraftText(baseURL: string, route: string, draft: DraftSpecResult, day: string, who: DraftWho | null = null): string {
  return draftText(baseURL, route, draft, who, day);
}

/**
 * A draft spec for each new route of a changed-only run (PLAN.md: never silently skipped). Drafts go
 * to `<runDir>/drafts/`, never into the specs folder; a dynamic route has no concrete URL, so it gets none.
 * They are reported but never gate.
 */
export async function draftNewRoutes(opts: {
  routes: string[];
  baseURL: string;
  config: ResolvedConfig;
  browser: Browser;
  client: ModelClient | null;
  runDir: string;
}): Promise<{ drafts: ReportDraft[]; texts: Record<string, string>; warnings: string[] }> {
  const drafts: ReportDraft[] = [];
  const texts: Record<string, string> = {};
  const warnings: string[] = [];
  const taken = new Set<string>();
  // A visit that sends http.headers or http.credentials never asks for a logout or delete path, nor for an excluded one (D304)
  const carriesAccess = hasHttpAccess(opts.config.http);
  const excludes = [...DEFAULT_EXCLUDES, ...opts.config.crawl.exclude];
  const concrete = opts.routes.filter((route) => {
    if (/\[.+\]/.test(route)) return false;
    if (!carriesAccess) return true;
    const { pathname } = new URL(draftUrl(opts.baseURL, route));
    if (isDestructivePath(pathname)) warnings.push(`no draft for ${route}: ${DESTRUCTIVE_WITH_ACCESS}`);
    else if (matchesExcludeGlobs(excludes, pathname)) warnings.push(`no draft for ${route}: it matches an exclude glob (a built-in exclude or crawl.exclude), so it is not visited`);
    else return true;
    return false;
  });
  const visited = await Promise.all(concrete.map(async (route) => ({ route, page: await visit(opts.browser, draftUrl(opts.baseURL, route), opts.client !== null, opts.config.http, excludes) })));
  // a route that lands on another origin is not the app's page: no draft of it, and the reason is reported (D151); nor is
  // one that the server redirects into a logout or delete path while http.headers or http.credentials are sent (D304)
  const pages = visited.filter(({ route, page }) => {
    const error = 'error' in page ? page.error : undefined;
    const refused = [OFF_ORIGIN_ERROR, REDIRECTS_INTO_DESTRUCTIVE, REDIRECTS_INTO_EXCLUDED, REDIRECT_CHAIN_NOT_FOLLOWED].some((start) => error?.startsWith(start));
    if (!refused) return true;
    warnings.push(`no draft for ${route}: ${error}`);
    return false;
  });
  const made = await Promise.all(
    pages.map(async ({ route, page }) => {
      const known = 'title' in page;
      return {
        route,
        draft: await draftSpec({
          route,
          url: draftUrl(opts.baseURL, route),
          title: known ? page.title : '',
          ariaSnapshot: known ? page.ariaSnapshot : '',
          links: known ? page.links : [],
          ...(known && page.screenshot ? { screenshot: page.screenshot } : {}),
          client: opts.client,
          model: opts.config.model.planner,
        }),
      };
    }),
  );
  if (made.length > 0) await mkdir(join(opts.runDir, 'drafts'), { recursive: true });
  const day = todayUtc();
  const specsDir = resolve(opts.config.root, opts.config.specsDir);
  const items: RefreshItem[] = [];
  for (const { route, draft } of made) {
    const name = specFileName(route, taken);
    taken.add(name);
    // the flows the model drafted are not in the file a user copies: every flow change is a proposal (D372)
    const text = runDraftText(opts.baseURL, route, { ...draft, frontmatter: { ...draft.frontmatter, flows: [] } }, day, { model: opts.config.model.planner });
    await writeFile(join(opts.runDir, 'drafts', name), text);
    drafts.push({ route, file: `drafts/${name}`, drafted: draft.drafted });
    texts[`drafts/${name}`] = text;
    const flows = draft.frontmatter.flows;
    if (flows.length === 0) continue;
    // against the spec as it will be read once the file is copied into the specs folder under this name
    const spec = parseSpec(text, join(specsDir, name), specsDir).spec;
    items.push({
      specId: spec.id,
      relFile: `drafts/${name}`,
      status: 'draft',
      outcome: 'propose',
      why: 'flows',
      base: specFingerprint(spec),
      changes: [{ field: 'flows', before: [], after: flows }],
      patch: { flows },
    });
  }
  if (items.length > 0) {
    const file = proposalsFileOf('plan', { at: day, model: opts.config.model.planner }, items);
    const { all, taken, leftOut } = fitProposals([], file.proposals);
    const written = await writeRunFiles(opts.runDir, '', [[PROPOSALS_FILE, proposalsText({ ...file, proposals: all })]]);
    if (!written.ok) {
      warnings.push(`the flows the model drafted for the new routes could not be kept: ${written.message}`);
    } else {
      for (const proposal of taken) {
        warnings.push(`${proposal.relFile}: the flows the model drafted are a proposal and not in the draft: copy the draft into the specs folder, then show them with: smokejumper spec proposals ${shellQuote(opts.runDir)}`);
      }
      if (leftOut.length > 0) warnings.push(leftOutLine(leftOut, 'not kept').replace(/^warning: /, ''));
    }
  }
  return { drafts, texts, warnings };
}
