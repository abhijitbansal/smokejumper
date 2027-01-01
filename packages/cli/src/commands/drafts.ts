import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { draftSpec, type DraftSpecResult, type ModelClient } from '@smokejumper/ai';
import { bounded, DEFAULT_EXCLUDES, hasHttpAccess, isDestructivePath, ReadTimeout, redactText, type ReportDraft } from '@smokejumper/core';
import { matchesExcludeGlobs, parseSpec, resolveSpecUrl, specFileName, specFingerprint, type Flow, type ResolvedConfig } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { MISSING_LIBRARIES } from '../browser-error';
import { firstLine, plainLine } from '../text';
import { fitProposals, leftOutLine } from './plan-ingest-flows';
import { maskedFlows } from './plan-scrub';
import { draftText, todayUtc, type DraftWho } from './plan-write';
import { shellQuote } from './review-pack';
import { writeRunFiles } from './run-files';
import type { RefreshItem } from './spec-refresh-plan';
import { PROPOSALS_FILE, proposalsFileOf, proposalsText } from './spec-refresh-write';
import {
  DESTRUCTIVE_WITH_ACCESS,
  EXCLUDED_BESIDE,
  OFF_ORIGIN_ERROR,
  PAGE_NOT_READ,
  REDIRECT_CHAIN_NOT_FOLLOWED,
  REDIRECTS_INTO_ACTING,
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

/** What `draftNewRoutes` is given. */
interface NewRouteDrafts {
  routes: string[];
  baseURL: string;
  config: ResolvedConfig;
  browser: Browser;
  client: ModelClient | null;
  runDir: string;
  /** the run id, or `<name>/<id>`: how a warning names this run (never its absolute path) */
  runRef: string;
  /** `Date.now()` at the end of the run's time budget: the probe of a redirect asks nothing after it */
  deadline: number;
  /** how long each read of a new route's page may take; by default what a page pass gives its own */
  readMs?: number;
  /** takes the run's known secrets out of what is read of a page and of the draft made from it (D424) */
  scrub?: (text: string) => string;
  /** the same for the words of an error, which may name the home folder as well; `scrub` when absent */
  scrubFault?: (text: string) => string;
}

/** The start of the `error` of a page the browser did not open at all. */
const PAGE_NOT_OPENED = 'the browser could not open the page';
/** How long a browser for the drafts is given to start, and to close. */
const LAUNCH_MS = 60_000;
const CLOSE_MS = 10_000;

/** The routes a draft can be made of: not a dynamic one, and, with http access, not a logout, a delete or an excluded path (D304); each one left out is a warning. */
function concreteRoutes(opts: NewRouteDrafts, excludes: string[], warnings: string[]): string[] {
  // A visit that sends http.headers or http.credentials never asks for a logout or delete path, nor for an excluded one (D304)
  const carriesAccess = hasHttpAccess(opts.config.http);
  return opts.routes.filter((route) => {
    if (/\[.+\]/.test(route)) return false;
    if (!carriesAccess) return true;
    const { pathname } = new URL(draftUrl(opts.baseURL, route));
    if (isDestructivePath(pathname)) warnings.push(`no draft for ${route}: ${DESTRUCTIVE_WITH_ACCESS}`);
    else if (matchesExcludeGlobs(excludes, pathname)) warnings.push(`no draft for ${route}: it matches an exclude glob (a built-in exclude or crawl.exclude), so it is not visited`);
    else return true;
    return false;
  });
}

type VisitedRoute = { route: string; page: Awaited<ReturnType<typeof visit>> };

/** The visit of one new route. A fault of the browser is an `error` of this page, so the other routes go on. */
async function visitRoutePage(opts: NewRouteDrafts, route: string, excludes: string[]): Promise<VisitedRoute> {
  try {
    const { http, exclude, crawl } = opts.config;
    const page = await visit(opts.browser, draftUrl(opts.baseURL, route), opts.client !== null, http, excludes, exclude, opts.deadline, opts.readMs, crawl.excludeQuery);
    return { route, page };
  } catch {
    return { route, page: { status: null, error: PAGE_NOT_OPENED } };
  }
}

/** Whether the app answered for the route: a page that then was refused, or could not be read or drafted, was opened all the same. */
const wasOpened = ({ page }: VisitedRoute): boolean => 'title' in page || page.status !== null || page.opened === true;

/**
 * The pages of the routes, visited; one that lands elsewhere or cannot be read is left out with a warning. When there are
 * routes and no page of them was opened, `made` says so: that run checked nothing of what is new (D427).
 */
async function visitRoutePages(opts: NewRouteDrafts, concrete: string[], excludes: string[], made: Drafting): Promise<VisitedRoute[]> {
  const { warnings } = made;
  const visited = await Promise.all(concrete.map((route) => visitRoutePage(opts, route, excludes)));
  if (concrete.length > 0 && !visited.some(wasOpened)) made.noPageOpened = true;
  const scrub = opts.scrubFault ?? opts.scrub ?? asWritten;
  // a route that lands on another origin is not the app's page: no draft of it, and the reason is reported (D151); nor is
  // one that the server redirects into a logout or delete path while http.headers or http.credentials are sent (D304)
  return visited.filter(({ route, page }) => {
    const error = 'error' in page ? page.error : undefined;
    const starts = [OFF_ORIGIN_ERROR, REDIRECTS_INTO_DESTRUCTIVE, REDIRECTS_INTO_ACTING, REDIRECTS_INTO_EXCLUDED, EXCLUDED_BESIDE, REDIRECT_CHAIN_NOT_FOLLOWED, PAGE_NOT_READ, PAGE_NOT_OPENED];
    if (starts.some((start) => error?.startsWith(start))) {
      warnings.push(`no draft for ${route}: ${error}`);
      return false;
    }
    // no answer of the app: the route keeps its skeleton, and the cause is said
    if (error !== undefined && !wasOpened({ route, page })) warnings.push(`no page for ${route}: it could not be opened (${faultLine(error, scrub)}); its draft is a skeleton`);
    return true;
  });
}

const asWritten = (text: string): string => text;

/** The longest a timer can wait. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The draft of one page: the model's, or a skeleton without a model. The page's words are masked before the draft cuts them.
 * The model has until the end of the run's time budget (D424): with none left, or no answer by then, the draft is a skeleton
 * and `warnings` says so.
 */
async function draftPageSpec(opts: NewRouteDrafts, { route, page }: VisitedRoute, warnings: string[]): Promise<DraftSpecResult> {
  const known = 'title' in page;
  const scrub = opts.scrub ?? asWritten;
  const input = {
    route,
    url: draftUrl(opts.baseURL, route),
    title: known ? scrub(page.title) : '',
    ariaSnapshot: known ? scrub(page.ariaSnapshot) : '',
    links: known ? page.links.map(scrub) : [],
    ...(known && page.screenshot ? { screenshot: page.screenshot } : {}),
    model: opts.config.model.planner,
  };
  if (opts.client === null) return draftSpec({ ...input, client: null });
  const left = Math.min(opts.deadline - Date.now(), MAX_TIMER_MS);
  if (left > 0) {
    try {
      return await bounded(draftSpec({ ...input, client: opts.client }), left);
    } catch (e) {
      if (!(e instanceof ReadTimeout)) throw e;
    }
  }
  warnings.push(`no model draft for ${route}: the model did not answer within the time budget of the run; a skeleton was written`);
  return draftSpec({ ...input, client: null });
}

/** The draft of each page; one that cannot be made is left out with a warning. */
async function draftPageSpecs(opts: NewRouteDrafts, pages: VisitedRoute[], warnings: string[]): Promise<Array<{ route: string; draft: DraftSpecResult }>> {
  const made = await Promise.all(
    pages.map((visited) =>
      draftPageSpec(opts, visited, warnings).then(
        (draft) => ({ route: visited.route, draft }),
        () => ({ route: visited.route, draft: null }),
      ),
    ),
  );
  return made.flatMap(({ route, draft }) => {
    if (draft !== null) return [{ route, draft }];
    warnings.push(`no draft for ${route}: the draft could not be made`);
    return [];
  });
}

/** What the drafting of new routes made: the drafts with their texts, the warnings, and why no browser started. */
export interface Drafting {
  drafts: ReportDraft[];
  texts: Record<string, string>;
  warnings: string[];
  browserFault?: string;
  /** a browser started, routes were tried and no page of them was opened */
  noPageOpened?: true;
}

/**
 * A draft spec for each new route of a changed-only run (PLAN.md: never silently skipped). Drafts go
 * to `<runDir>/drafts/`, never into the specs folder; a dynamic route has no concrete URL, so it gets none.
 * They are reported but never gate. `made` is filled as the work goes, so what was done before a fault is kept.
 */
export async function draftNewRoutes(opts: NewRouteDrafts, made: Drafting = { drafts: [], texts: {}, warnings: [] }): Promise<Drafting> {
  const { drafts, texts, warnings } = made;
  const taken = new Set<string>();
  const excludes = [...DEFAULT_EXCLUDES, ...opts.config.crawl.exclude, ...opts.config.exclude];
  const concrete = concreteRoutes(opts, excludes, warnings);
  const pages = await visitRoutePages(opts, concrete, excludes, made);
  const planned = await draftPageSpecs(opts, pages, warnings);
  const day = todayUtc();
  const specsDir = resolve(opts.config.root, opts.config.specsDir);
  const withFlows: Array<{ name: string; text: string; flows: Flow[] }> = [];
  for (const { route, draft } of planned) {
    const name = specFileName(route, taken);
    taken.add(name);
    try {
      // the flows the model drafted are not in the file a user copies: every flow change is a proposal (D372)
      // a model may read a secret off the screenshot: what it wrote is masked too (D424)
      const scrub = opts.scrub ?? asWritten;
      const text = scrub(runDraftText(opts.baseURL, route, { ...draft, frontmatter: { ...draft.frontmatter, flows: [] } }, day, { model: opts.config.model.planner }));
      await mkdir(join(opts.runDir, 'drafts'), { recursive: true });
      await writeFile(join(opts.runDir, 'drafts', name), text);
      drafts.push({ route, file: `drafts/${name}`, drafted: draft.drafted });
      texts[`drafts/${name}`] = text;
      withFlows.push({ name, text, flows: maskedFlows(draft.frontmatter.flows, scrub) });
    } catch (e) {
      warnings.push(`no draft for ${route}: it could not be written (${plainLine((e as NodeJS.ErrnoException).code ?? 'error')})`);
    }
  }
  warnings.push(...(await proposeDraftFlows({ runDir: opts.runDir, runRef: opts.runRef, specsDir, day, model: opts.config.model.planner, drafted: withFlows })));
  return made;
}

/** How every warning begins that says the browser of the drafts did not start, whatever the cure. */
export const NOT_STARTED = 'the browser could not be started';
const NO_BROWSER = `${NOT_STARTED}; is it installed (npx playwright install chromium)?`;
const MAX_FAULT_CHARS = 500;
/** Why the browser of the drafts did not start, for a fault in the words of `launchRunBrowser`. Missing libraries have a cure of their own. */
const notStarted = (fault: string): string => (fault === MISSING_LIBRARIES ? `${NOT_STARTED}: ${fault}` : `${NO_BROWSER} (${fault})`);
// what `launchRunBrowser` puts around the browser's own words: `NO_BROWSER` says both already
const LAUNCH_WRAPPING = /^could not start the browser: |\. Install it with: npx playwright install chromium$/g;

/** The first line of an error as a report and a terminal may quote it: the known secrets out, then redacted, then cut. */
function faultLine(e: unknown, scrub: (text: string) => string): string {
  const message = e instanceof Error ? e.message : String(e);
  return redactText(scrub(plainLine(firstLine(message).replace(LAUNCH_WRAPPING, '')))).slice(0, MAX_FAULT_CHARS);
}

/**
 * `draftNewRoutes` in a browser of its own, which this starts and closes. It never throws and does not wait without end:
 * the passes are finished when it runs, and their report is written after it. A browser that does not start and any other
 * fault are warnings, with the first line of the error; the drafts made before a fault are kept.
 */
export async function draftInOwnBrowser(
  launch: () => Promise<Browser>,
  opts: Omit<NewRouteDrafts, 'browser'>,
  limits: { launchMs: number; closeMs: number } = { launchMs: LAUNCH_MS, closeMs: CLOSE_MS },
): Promise<Drafting> {
  const concrete = opts.routes.filter((route) => !/\[.+\]/.test(route));
  const scrub = opts.scrubFault ?? opts.scrub ?? asWritten;
  const starting = launch();
  let browser: Browser;
  try {
    browser = await bounded(starting, limits.launchMs);
  } catch (e) {
    // one that starts after the limit is closed, not left running
    starting.then((late) => late.close()).catch(() => undefined);
    // a start that gave no answer in time has no error of its own to quote
    const why = e instanceof ReadTimeout ? NO_BROWSER : notStarted(faultLine(e, scrub));
    return { drafts: [], texts: {}, warnings: concrete.map((route) => `no draft for ${route}: ${why}`), browserFault: why };
  }
  const result: Drafting = { drafts: [], texts: {}, warnings: [] };
  await draftNewRoutes({ ...opts, browser }, result).catch((e: unknown) => {
    result.warnings.push(`the drafting of new routes did not finish: ${faultLine(e, scrub)}`);
  });
  await bounded(browser.close(), limits.closeMs).catch(() => {
    result.warnings.push(`the browser that drafted ${concrete.join(', ')} did not close`);
  });
  return result;
}

/**
 * The flows of the drafts of a changed-only run, kept as proposals in `spec-proposals.json` of the run folder (D372). Returns the
 * warnings of the report: one for each proposal, the one that names the flows left out by the cap (D371), and one for each fault. A
 * fault (a draft that does not parse as the spec it becomes, a run folder that cannot be written) is a warning and never a throw, so
 * the report of the run is still written (N2). A warning names the run by its reference, never by the path of the run folder: the
 * report, the shareable copy and the pull request comment would otherwise carry the name of the account (N1), and a fault is said by
 * its code, not by a message that holds a path.
 */
export async function proposeDraftFlows(opts: {
  runDir: string;
  runRef: string;
  specsDir: string;
  day: string;
  model: string;
  drafted: ReadonlyArray<{ name: string; text: string; flows: Flow[] }>;
}): Promise<string[]> {
  const warnings: string[] = [];
  const items: RefreshItem[] = [];
  for (const { name, text, flows } of opts.drafted) {
    if (flows.length === 0) continue;
    try {
      // against the spec as it will be read once the file is copied into the specs folder under this name
      const spec = parseSpec(text, join(opts.specsDir, name), opts.specsDir).spec;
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
    } catch {
      warnings.push(`drafts/${name}: the flows the model drafted could not be kept: the draft does not parse as a spec`);
    }
  }
  if (items.length === 0) return warnings;
  const file = proposalsFileOf('plan', { at: opts.day, model: opts.model }, items);
  const fitted = fitProposals([], file.proposals);
  const lost = 'the flows the model drafted for the new routes could not be kept';
  try {
    const written = await writeRunFiles(opts.runDir, '', [[PROPOSALS_FILE, proposalsText({ ...file, proposals: fitted.all })]]);
    if (!written.ok) return [...warnings, `${lost}: ${PROPOSALS_FILE} could not be written in the run folder (a link or a folder is in the way)`];
  } catch (e) {
    return [...warnings, `${lost}: the run folder could not be written (${plainLine((e as NodeJS.ErrnoException).code ?? 'error')})`];
  }
  for (const proposal of fitted.taken) {
    warnings.push(`${proposal.relFile}: the flows the model drafted are a proposal and not in the draft: copy the draft into the specs folder, then show them with: smokejumper spec proposals ${shellQuote(opts.runRef)}`);
  }
  if (fitted.leftOut.length > 0) warnings.push(leftOutLine(fitted.leftOut, 'not kept').replace(/^warning: /, ''));
  return warnings;
}
