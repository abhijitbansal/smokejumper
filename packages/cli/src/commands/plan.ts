import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Option, type Command } from 'commander';
import { draftSpec, type DraftSpecResult } from '@smokejumper/ai';
import { createRunDir, redactText } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';
import { collectExclude, EXCLUDE_OPTION } from '../exclude';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { firstLine, plainLine, redactTyped } from '../text';
import type { Scrub } from '../provenance/known-secrets';
import { savedTextScrubberOf } from '../provenance/run-setup';
import type { Crawled } from './page-data';
import { scrubbedDraft, scrubbedPage } from './plan-scrub';
import { distinctRequests, parseRouteArg, parseRoutesFile, planSetup, routeCovered, routeOf, specsCoveringRequest, visitPages, type PlanFlags, type RouteRequest } from './plan-pages';
import { runPlanIngest } from './plan-ingest';
import { proposeFlows } from './plan-ingest-flows';
import { runPlanPack } from './plan-pack';
import { runPlanRefresh } from './plan-refresh-pack';
import { runNameFrom, runUser } from './run-name';
import { checkDraftParses, draftLabel, todayUtc, writeDrafts, type DraftFormat } from './plan-write';
import { atPageAddress, credentialPathLine, holdsCredentialPath, queryKeptLine, queryLeftOutLines, type QueryLeftOut } from './spec-address';
import { selectByTags, collectTag } from './spec-tags';
import { withSession, type Session } from '../session';
import { checkReachable, clientFromConfig, launchBrowser, modelAvailable, NO_MODEL_RUN_CONSEQUENCE } from './shared';

export interface PlanOptions extends PlanFlags {
  /** false with --no-model */
  model?: boolean;
  /** write the evidence for an agent to draft from, instead of drafting (D237) */
  pack?: boolean;
  /** write the drafts an agent made from a pack (D237) */
  ingest?: string;
  /** with --pack: file the pack run under `<runsDir>/<name>/` (also SMOKEJUMPER_RUN_ID) */
  runId?: string;
  /** with --pack: a file with one route per line (`#` starts a comment) */
  routesFile?: string;
  /** write the pages of the specs that exist, for an agent to refresh them from (D333) */
  refresh?: boolean;
  /** with --refresh: only the specs that carry one of these tags (repeatable, D334) */
  tag?: string[];
  /** write every draft as a .md file or as an entry of specs.yaml (default: specs.yaml; no draft has a flow, the flows are proposals, D372) */
  format?: DraftFormat;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Where the flows of a draft without a proposal are, as `plan` tells the user when `spec-proposals.json` is full: nowhere, and how to get them
 * again. A model answer is not written to a file, and `plan` skips a route that a draft covers, so the way back is another draft or a refresh (R13).
 */
export const FLOWS_NOT_KEPT = 'not kept (plan skips a route that a draft covers: delete that draft and plan its route again, or run plan --refresh <route> for it)';

/**
 * The routes `plan` is asked for. Without --pack there is at most one, as typed. With --pack they are the arguments, then the
 * lines of --routes-file, each route once (D251); --all crawls for the routes, so it takes none. `errors` are lines for exit 2.
 */
async function routeRequests(routes: readonly string[], options: PlanOptions, io: Io): Promise<RouteRequest[] | { errors: string[] }> {
  if (options.pack !== true) {
    if (routes.length > 1) return { errors: ['plan drafts one route at a time; pass several routes with --pack, or use --all'] };
    if (options.routesFile !== undefined) return { errors: ['--routes-file only applies together with --pack'] };
    return routes.map((target) => ({ target }));
  }
  if (options.all) {
    if (options.routesFile !== undefined) return { errors: ['--routes-file and --all cannot be combined: --all crawls for the routes'] };
    return [];
  }
  const requests: RouteRequest[] = [];
  const errors: string[] = [];
  for (const arg of routes) {
    const read = parseRouteArg(arg);
    if ('error' in read) errors.push(read.error);
    else requests.push(read);
  }
  if (options.routesFile !== undefined) {
    const file = resolve(io.cwd, options.cwd ?? '.', options.routesFile);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (e) {
      return { errors: [`cannot read ${file}: ${firstLine((e as Error).message)}`] };
    }
    const parsed = parseRoutesFile(text, options.routesFile);
    if ('errors' in parsed) errors.push(...parsed.errors);
    else requests.push(...parsed.requests);
  }
  return errors.length > 0 ? { errors } : distinctRequests(requests);
}

/**
 * `plan --refresh [route...]` (D333): the specs that cover the routes (every spec without a route), packed with the page of each.
 * A route that no spec covers is exit 2 with nothing visited; the browser is started by `runPlanRefresh`, after the site answers.
 */
async function runRefresh(routes: readonly string[], options: PlanOptions, io: Io, fail: (message: string) => number, session: Session): Promise<number> {
  const named = runNameFrom(options, io.env);
  if ('error' in named) return fail(named.error);
  const requests: RouteRequest[] = [];
  const errors: string[] = [];
  for (const arg of routes) {
    // the route of a dynamic spec, as the spec writes it (`/products/[id]`), selects that spec; its page is read at the spec's `url`
    const pattern = arg.startsWith('/') && !(arg.split(/[?#]/, 1)[0] as string).includes('=') && (arg.split(/[?#]/, 1)[0] as string).includes('[');
    const read = pattern ? { route: arg, target: arg } : parseRouteArg(arg);
    if ('error' in read) errors.push(plainLine(redactTyped(read.error)));
    else requests.push(read);
  }
  const setup = await planSetup(io, options, true, session);
  if ('error' in setup) return fail(setup.error);
  const selected = new Map<string, Spec>();
  for (const request of distinctRequests(requests)) {
    const covering = specsCoveringRequest(setup, request);
    // the route is redacted on its own: a credential path parameter runs up to the next ";" of the sentence
    if (covering.length === 0) errors.push(`no spec covers ${plainLine(redactTyped(request.route ?? request.target))}; draft one with plan --pack`);
    for (const spec of covering) selected.set(spec.id, spec);
  }
  if (errors.length > 0) {
    for (const message of errors) io.err(`error: ${message}\n`);
    return 2;
  }
  // --tag (D334): each tag must match a spec of the project; with routes, only the specs that both select are refreshed
  const tags = options.tag ?? [];
  const tagged = selectByTags(setup.specs, tags);
  if ('error' in tagged) return fail(tagged.error);
  const bySelection = requests.length === 0 ? setup.specs : [...selected.values()];
  const carrying = new Set(tagged.specs.map((s) => s.id));
  const specs = tags.length === 0 ? bySelection : bySelection.filter((s) => carrying.has(s.id));
  if (tags.length > 0 && requests.length > 0 && specs.length === 0) return fail(`the routes and ${tags.map((t) => `--tag "${t}"`).join(' ')} select no spec together`);
  if (specs.length === 0) {
    io.err('plan --refresh: no spec to refresh; draft specs with plan --pack\n');
    return 0;
  }
  await checkReachable(setup.baseURL, setup.config.http);
  return runPlanRefresh(io, setup, specs, named.name, session);
}

/** What is wrong with `--refresh` and a flag that cannot go with it, or null. */
function refreshFlagProblem(options: PlanOptions): string | null {
  if (options.pack === true) return '--refresh already writes a pack: drop --pack';
  if (options.ingest !== undefined) return '--refresh and --ingest cannot be combined: --refresh writes the evidence for an agent, --ingest reads the answer it wrote';
  if (options.all) return '--refresh cannot be combined with --all: it refreshes the specs that exist; name routes to narrow it';
  if (options.format !== undefined) return '--format cannot be combined with --refresh: a refresh pack writes no spec';
  if (options.routesFile !== undefined) return '--routes-file only applies together with --pack: --refresh takes its routes as arguments';
  return null;
}

/** What is wrong with the flags of a draft, a pack or an ingest (no `--refresh`), or null. */
function modeFlagProblem(options: PlanOptions): string | null {
  if (options.tag !== undefined) return '--tag only applies together with --refresh';
  if (options.pack === true && options.ingest !== undefined) return '--pack and --ingest cannot be combined: --pack writes the evidence for an agent, --ingest reads the answer it wrote';
  if (options.pack === true && options.format !== undefined) return '--format cannot be combined with --pack: a pack writes no spec; pass it to plan --ingest';
  return null;
}

/** What `--ingest` cannot go with, or null: it writes the drafts of a pack, and the pack holds the routes and the base URL. */
function ingestFlagProblem(routes: readonly string[], options: PlanOptions): string | null {
  const given = [
    ...(routes.length > 0 ? ['a route'] : []),
    ...(options.all ? ['--all'] : []),
    ...(options.baseUrl !== undefined ? ['--base-url'] : []),
    ...(options.routesFile !== undefined ? ['--routes-file'] : []),
  ];
  return given.length > 0 ? `--ingest cannot be combined with ${given.join(' or ')}: it writes the drafts of a pack, and the pack holds the routes and the base URL` : null;
}

type PlanSetup = Exclude<Awaited<ReturnType<typeof planSetup>>, { error: string }>;

interface Planned {
  route: string;
  draft: DraftSpecResult;
  queryLeftOut: QueryLeftOut[];
}

/** A draft for each crawled page that has no spec yet (a skeleton when there is no model), the known secrets out of it. */
async function draftPages(fresh: Crawled[], client: ReturnType<typeof clientFromConfig>['client'], config: PlanSetup['config'], scrub: Scrub): Promise<Planned[]> {
  return Promise.all(
    fresh.map(async (crawled) => {
      const page = scrubbedPage(crawled, scrub);
      const route = scrub(routeOf(crawled));
      const drafted = await draftSpec({
        route,
        url: page.url,
        title: page.title,
        ariaSnapshot: page.ariaSnapshot,
        links: page.links,
        ...(page.screenshot ? { screenshot: page.screenshot } : {}),
        client,
        model: config.model.planner,
      });
      return { route, ...atPageAddress(scrubbedDraft(drafted, scrub), page.url, config.crawl.excludeQuery) };
    }),
  );
}

/** Writes the drafts, tells what was written and, when the model drafted flows, files them as proposals in `llmLogDir`. */
export async function writeAndReport(
  io: Io,
  setup: PlanSetup,
  options: PlanOptions,
  drafts: Planned[],
  skipped: number,
  client: ReturnType<typeof clientFromConfig>['client'],
  llmLogDir: string,
): Promise<number> {
  const { config, baseURL, specsDir } = setup;
  // The flows the model drafted are not written into a draft: every flow change is a proposal (D372), because a flow is a step a later run
  // performs and the model read page text that may steer it. They go to spec-proposals.json of the run folder made above.
  // the check `plan --ingest` makes of an answer: a file the next run could not read is not written
  const planned = drafts
    .map((d) => ({ ...d, draft: { ...d.draft, frontmatter: { ...d.draft.frontmatter, flows: [] } }, flows: d.draft.frontmatter.flows }))
    .filter(({ route, draft }) => {
      try {
        checkDraftParses({ specsDir, root: config.root, baseURL }, route, draft, options.format, { who: { model: config.model.planner }, day: todayUtc() });
        return true;
      } catch (e) {
        io.err(`warning: skipped ${plainLine(redactText(route))}: the spec file would not parse: ${plainLine(redactText(firstLine((e as Error).message)))}\n`);
        return false;
      }
    });
  const written = await writeDrafts({
    specsDir,
    root: config.root,
    baseURL,
    drafts: planned.map(({ route, draft }) => ({ route, draft })),
    who: { model: config.model.planner }, // a skeleton names nobody; a model draft names the planner model it called
    day: todayUtc(),
    ...(options.format !== undefined ? { format: options.format } : {}),
  });
  setOutcome(io, 'plan', { drafted: written.length });
  const byModel = planned.filter((d) => d.draft.drafted === 'model').length;
  const kinds = byModel === 0 ? 'skeletons' : byModel === planned.length ? `${byModel} by the model` : `${byModel} by the model, ${planned.length - byModel} skeletons`;
  io.err(
    `plan: drafted ${plural(written.length, 'spec')}${written.length > 0 ? ` (${kinds})` : ''}${skipped > 0 ? `, skipped ${skipped} that already have a spec` : ''}\n`,
  );
  for (const w of written) io.err(`  ${draftLabel(w)}  ${redactText(w.route)}\n`);
  for (const d of planned) {
    const said = `${queryLeftOutLines(d.route, d.queryLeftOut)}${queryKeptLine(d.route, d.draft.frontmatter.url)}`;
    if (said !== '') io.err(said);
  }
  if (client) io.err(`  model calls: ${client.calls}, cost $${client.spentUsd.toFixed(4)}\n`);
  if (llmLogDir === '' || !planned.some((p) => p.flows.length > 0)) return 0;
  return proposeFlows({
    specsDir,
    root: config.root,
    todo: planned,
    written,
    stamp: { at: todayUtc(), model: config.model.planner },
    target: { ok: true, runDir: llmLogDir, earlier: null },
    left: FLOWS_NOT_KEPT,
    io,
  });
}

/** `plan` without `--pack`, `--ingest` and `--refresh`: crawls the pages that have no spec, drafts each one and writes the drafts. */
async function draftSpecs(io: Io, setup: PlanSetup, requests: readonly RouteRequest[], options: PlanOptions, fail: (message: string) => number): Promise<number> {
  const { config, baseURL, specs } = setup;
  // this folder holds llm.jsonl and maybe spec-proposals.json, never a report: latest.txt keeps naming the last run that has one (F16)
  const llmLogDir = modelAvailable(io, config, options)
    ? (await createRunDir(resolve(config.root, config.runsDir), undefined, { user: runUser(config, io.env), root: config.root, pointer: false })).runDir
    : '';
  const { client, warnings } = clientFromConfig(io, config, options, () => join(llmLogDir, 'llm.jsonl'));
  for (const w of warnings) io.err(`warning: ${w.replace(NO_MODEL_RUN_CONSEQUENCE, 'specs are drafted as skeletons')}\n`);

  const browser = await launchBrowser(io);
  let crawled: Crawled[];
  try {
    const visited = await visitPages(io, browser, setup, requests[0]?.target, options, client !== null);
    if ('error' in visited) return fail(visited.error);
    crawled = visited;
  } finally {
    await browser.close();
  }

  const fresh = crawled.filter((p) => !routeCovered(specs, baseURL, p.pathname));
  const scrub = savedTextScrubberOf(config, io.env);
  // refused before the model is asked: a page whose path holds a credential gets no spec
  const open = fresh.filter((p) => {
    const path = scrub(routeOf(p));
    if (!holdsCredentialPath(path)) return true;
    io.err(credentialPathLine(path));
    return false;
  });
  const drafts = await draftPages(open, client, config, scrub);
  return writeAndReport(io, setup, options, drafts, crawled.length - fresh.length, client, llmLogDir);
}

export async function runPlan(routes: string[], options: PlanOptions, callerIo: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(callerIo, options, 'plan', async (session) => {
    // the session's io: what the body prints is also logged (a `warning: ` or `error: ` line)
    const { io } = session;
    const fail = (message: string): number => {
      io.err(`error: ${message}\n`);
      return 2;
    };
    setOutcome(io, 'plan', { mode: options.refresh === true ? 'refresh' : options.ingest !== undefined ? 'ingest' : options.pack === true ? 'pack' : 'draft' });
    if (options.refresh === true) {
      const problem = refreshFlagProblem(options);
      return problem !== null ? fail(problem) : runRefresh(routes, options, io, fail, session);
    }
    const modeProblem = modeFlagProblem(options);
    if (modeProblem !== null) return fail(modeProblem);
    if (options.ingest !== undefined) {
      const conflict = ingestFlagProblem(routes, options);
      return conflict !== null ? fail(conflict) : runPlanIngest(options.ingest, options, io, session);
    }
    // only a pack or a refresh pack is a run: SMOKEJUMPER_RUN_ID, exported for a whole job, is not read without --pack or --refresh
    if (options.runId !== undefined && options.pack !== true) return fail('--run-id only applies together with --pack or --refresh: plan writes specs, and only a pack or a refresh pack is a run');
    let runName: string | undefined;
    if (options.pack === true) {
      const named = runNameFrom(options, io.env);
      if ('error' in named) return fail(named.error);
      runName = named.name;
    }

    const requests = await routeRequests(routes, options, io);
    if ('errors' in requests) {
      for (const message of requests.errors) io.err(`error: ${plainLine(redactTyped(message))}\n`);
      return 2;
    }

    const setup = await planSetup(io, options, requests.length > 0, session);
    if ('error' in setup) return fail(setup.error);

    await checkReachable(setup.baseURL, setup.config.http);
    if (options.pack === true) return runPlanPack(io, setup, requests, options, runName, session);
    return draftSpecs(io, setup, requests, options, fail);
  }, flags === undefined ? {} : { given: flags });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('plan')
    .description('draft a spec (status: draft) for each route that has none; never overwrites an existing spec, but --ingest corrects an untouched draft that the same run wrote')
    .argument('[routes...]', 'a path such as /checkout, or a full URL on the base origin; with --pack several, a dynamic one as <route>=<path>; with --refresh, the routes whose specs to refresh')
    .option('--all', 'crawl from the base URL and draft every route without a spec')
    .option('--base-url <url>', 'override baseURL from the config')
    .option('--no-model', 'never call the model: write skeleton specs')
    .option('--pack', "write the evidence for an agent's own model to draft the specs from (no model call here), instead of drafting")
    .option('--refresh', "write the pages of the specs that exist (or of the routes given) for an agent's own model to refresh them from (no model call here)")
    .option('--ingest <file>', "validate the drafts (or, for a --refresh pack, the spec updates) an agent wrote for a pack and write them")
    .option('--routes-file <file>', 'with --pack: a file with one route per line')
    .option('--tag <tag>', 'with --refresh: only the specs that carry this tag (repeat it for more: any of them)', collectTag)
    .option('--run-id <name>', 'with --pack or --refresh: file the pack run under <runsDir>/<name>/ (also SMOKEJUMPER_RUN_ID)')
    .option(...EXCLUDE_OPTION, collectExclude)
    .addOption(
      new Option('--format <format>', 'write every draft as a .md file or as an entry of specs.yaml (default: specs.yaml); a draft has no flow, its flows are a proposal').choices([
        'md',
        'yaml',
      ]),
    )
    .action(async (routes: string[], _opts: PlanOptions, cmd: Command) => {
      setCode(await runPlan(routes, cmd.optsWithGlobals<PlanOptions>(), io, givenFlags(cmd)));
    });
}
