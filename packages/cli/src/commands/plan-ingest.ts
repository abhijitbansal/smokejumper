import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { draftFromPlannerOutput, PlannerOutputSchema, type DraftSpecResult } from '@smokejumper/ai';
import { redactDeep, redactText } from '@smokejumper/core';
import { loadSpecs, type Flow, type Spec } from '@smokejumper/spec';
import { errorText } from '../error-text';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import type { Scrub } from '../provenance/known-secrets';
import { savedTextScrubberOf } from '../provenance/run-setup';
import { useConfig, type Session } from '../session';
import { firstLine, plainLine } from '../text';
import { parsePlanPack, PlanAnswerSchema, type PlanAnswer, type PlanPack, type PlanPackRoute } from './plan-answer';
import type { PlanOptions } from './plan';
import { routeCovered } from './plan-pages';
import { maskedText, scrubbedDraft } from './plan-scrub';
import { checkDraftParses, draftLabel, specsYamlProblem, todayUtc, writeDrafts, type DraftWho, type WrittenDraft } from './plan-write';
import { flowsTarget, proposeFlows } from './plan-ingest-flows';
import { flowWarnings } from './plan-warnings';
import { NOT_AS_WRITTEN, readWritten, recordWritten, redraftOf, rewriteDraft, type Redraft, type WrittenRecord } from './plan-redraft';
import { ingestRefresh } from './plan-refresh-ingest';
import { shellQuote } from './review-pack';
import { configSignsIn } from './review-refresh';
import { notJson, readRunFile } from './run-files';
import { atPageAddress, CREDENTIAL_PATH, holdsCredentialPath, holdsMasked, queryKeptLine, queryLeftOutLines, type QueryLeftOut } from './spec-address';
import { reviewDay, type RefreshStamp } from './spec-refresh-plan';

const MAX_ERRORS_SHOWN = 50;
const MAX_ROUTES_LISTED = 20;

const usageError = (io: Io, message: string): number => {
  io.err(`error: ${message}\n`);
  return 2;
};

const jsonPath = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>((out, key) => (typeof key === 'number' ? `${out}[${key}]` : out === '' ? String(key) : `${out}.${String(key)}`), '') || '(root)';

/** One problem of the answer, with the draft it belongs to (-1: the answer itself, listed first). */
interface Problem {
  index: number;
  text: string;
}

const draftIndex = (path: ReadonlyArray<PropertyKey>): number => (path[0] === 'drafts' && typeof path[1] === 'number' ? path[1] : -1);

function routesLine(routes: string[]): string {
  const more = routes.length - MAX_ROUTES_LISTED;
  return `routes of this pack: ${routes.slice(0, MAX_ROUTES_LISTED).map((r) => plainLine(redactText(r))).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/** The problems of the answer's shape (the schema, which holds the limits of the model path) and of its routes (each a route of the pack, once). */
function answerProblems(answer: unknown, packRoutes: PlanPackRoute[], byRoute: Map<string, PlanPackRoute>): Problem[] {
  const found: Problem[] = [];
  const parsed = PlanAnswerSchema.safeParse(answer);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.code === 'unrecognized_keys') for (const key of issue.keys) found.push({ index: draftIndex(issue.path), text: `${jsonPath([...issue.path, key])}: unknown key` });
      else found.push({ index: draftIndex(issue.path), text: `${jsonPath(issue.path)}: ${issue.message}` });
    }
  }
  const drafts = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as { drafts?: unknown }).drafts : undefined;
  if (Array.isArray(drafts)) {
    const first = new Map<string, number>();
    let badRoute = false;
    drafts.forEach((item: unknown, index) => {
      const route = typeof item === 'object' && item !== null ? (item as { route?: unknown }).route : undefined;
      if (typeof route !== 'string' || route === '') return;
      const entry = byRoute.get(route);
      if (entry === undefined) {
        badRoute = true;
        found.push({ index, text: `drafts[${index}].route: ${JSON.stringify(plainLine(route))} is not a route of this pack` });
        return;
      }
      // keyed on the pack's route, not the text written: a route and its redacted form are one route
      const earlier = first.get(entry.route);
      if (earlier === undefined) first.set(entry.route, index);
      else found.push({ index, text: `drafts[${index}].route: a second draft for ${JSON.stringify(plainLine(route))} (drafts[${earlier}] is the first)` });
    });
    // the routes once, first, so a long list is not repeated per error or cut off by the cap
    if (badRoute) found.push({ index: -1, text: routesLine(packRoutes.map((r) => r.route)) });
  }
  return found.sort((a, b) => a.index - b.index);
}

const noteFor = (drafter: { model?: string | undefined; harness?: string | undefined }): string => {
  const who = plainLine(drafter.harness?.trim() || drafter.model?.trim() || 'an agent').trim();
  return `Drafted by ${who} from smokejumper plan --pack. Review it, then set status to approved in a pull request.`;
};

/** The project the ingest runs in, or why the pack is not of it (the config, then the specs folder). */
async function projectOf(pack: PlanPack, io: Io, options: PlanOptions, session?: Session): Promise<{ specsDir: string; root: string; specs: Spec[]; baseURL: string; access: boolean; excludeQuery: string[]; scrub: Scrub } | string> {
  const { cwd, config, search } = await loadProjectConfig(io, { ...options, needed: true });
  if (config === null) return noConfigMessage(cwd, 'init', search);
  useConfig(session, config, io.env);
  const specsDir = resolve(config.root, config.specsDir);
  const here = config.file ?? ''; // as `plan --pack` records it
  if (pack.configPath !== here) return `this pack was built for ${plainLine(pack.configPath)}; the current project is ${plainLine(here)}`;
  if (pack.specsDir !== specsDir) return `this pack was built for the specs folder ${plainLine(pack.specsDir)}; the current project writes to ${plainLine(specsDir)}`;
  const unsafe = await specsYamlProblem(specsDir, config.root);
  if (unsafe !== null) return unsafe;
  const loaded = await loadSpecs(specsDir, config.root);
  for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${errorText(err.message)}\n`);
  return { specsDir, root: config.root, specs: loaded.specs, baseURL: pack.baseURL, access: configSignsIn(config, io.env), excludeQuery: config.crawl.excludeQuery, scrub: savedTextScrubberOf(config, io.env) };
}

/**
 * The draft of an answer's item for a route: the planner's draft, plus the `summary`, `criticality` and `tags` the agent gave
 * (D351). A draft that has at least one of the three, from a pack that has a valid `packedAt`, is stamped
 * `reviewed: { at: <the UTC day of the pack>, ...drafter }`: the day the pages were read, not the day of the ingest. An empty
 * `tags` list is no tag, and `PlannerOutputSchema.parse` would drop the three keys, so they are read from the item.
 */
function withFirstReview(draft: DraftSpecResult, item: PlanAnswer['drafts'][number], drafter: DraftWho, packDay: string | null): DraftSpecResult {
  const given = {
    ...(item.summary === undefined ? {} : { summary: item.summary }),
    ...(item.criticality === undefined ? {} : { criticality: item.criticality }),
    ...(item.tags === undefined || item.tags.length === 0 ? {} : { tags: item.tags }),
  };
  if (Object.keys(given).length === 0) return draft;
  const reviewed =
    packDay === null
      ? {}
      : { reviewed: { at: packDay, ...(drafter.model === undefined ? {} : { model: drafter.model }), ...(drafter.harness === undefined ? {} : { harness: drafter.harness }) } };
  return { ...draft, frontmatter: { ...draft.frontmatter, ...given, ...reviewed } };
}

/** A step of the ingest that may end it: its value, or the exit code. */
type Loaded<T> = { value: T } | number;

/** The answer file, read and parsed; an exit code when it cannot be read or is no JSON. */
async function readAnswer(answerFile: string, io: Io): Promise<Loaded<unknown>> {
  let answerText: string;
  try {
    answerText = await readFile(answerFile, 'utf8');
  } catch (e) {
    return usageError(io, `cannot read ${plainLine(answerFile)}: ${errorText(firstLine((e as Error).message))}`);
  }
  try {
    // free text that ends in a committed file is redacted before it is checked, so the limits apply to the text as it is
    // stored (a 1000-character summary with `?key=1` is longer after it) and a secret shape is never written (D351)
    return { value: redactDeep(JSON.parse(answerText)) };
  } catch (e) {
    return usageError(io, `${plainLine(answerFile)} ${notJson(answerText, e)}`);
  }
}

/** The pack beside the answer file, read and parsed; an exit code when there is none or it is not one. */
async function readPack(answerFile: string, io: Io): Promise<Loaded<PlanPack>> {
  const packFile = join(dirname(answerFile), 'pack.json');
  let packText: string;
  try {
    // a run folder may be a downloaded artifact or a hand edit (D270): a regular file of at most 20 MB, never through a link
    packText = await readRunFile(dirname(answerFile), 'pack.json');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return usageError(io, `no pack.json beside ${plainLine(answerFile)}: write the answer where "smokejumper plan --pack" says (<run>/plan/answer.json)`);
    }
    return usageError(io, `cannot read ${plainLine(packFile)}: ${errorText(firstLine((e as Error).message))}`);
  }
  let rawPack: unknown;
  try {
    rawPack = JSON.parse(packText);
  } catch (e) {
    return usageError(io, `${plainLine(packFile)} ${notJson(packText, e)}`);
  }
  const read = parsePlanPack(rawPack);
  if ('error' in read) return usageError(io, `${plainLine(packFile)}${read.error.startsWith(':') ? '' : ' '}${read.error}`);
  return { value: read.pack };
}

type IngestProject = Exclude<Awaited<ReturnType<typeof projectOf>>, string>;
/** `replaces`: the draft of an earlier ingest of this run that this one is written over (D440). */
type PlannedDraft = { route: string; draft: ReturnType<typeof draftFromPlannerOutput>; flows: Flow[]; replaces?: Redraft; queryLeftOut: QueryLeftOut[] };

/** The specs that keep a route, and why the answer does not replace them. */
interface Kept {
  why: string;
  specs: Spec[];
}

/** What stands at each covered route the answer drafts: a draft that may be replaced, or the specs that are left alone. */
type Standing = Map<string, Redraft | Kept>;

async function standingSpecs(answered: readonly PlanPackRoute[], project: IngestProject, earlier: Map<string, WrittenRecord>): Promise<Standing> {
  const standing: Standing = new Map();
  for (const r of answered) {
    const covering = project.specs.filter((s) => routeCovered([s], project.baseURL, r.route));
    if (covering.length === 0) continue;
    const found = await redraftOf(covering, earlier.get(project.scrub(r.route)));
    standing.set(r.route, 'why' in found ? { ...found, specs: covering } : found);
  }
  return standing;
}

/** The `--cwd` and `--config` this command was given, as a shell takes them. */
const projectFlags = (options: PlanOptions): string =>
  [
    ['--cwd', options.cwd],
    ['--config', options.config],
  ]
    .map(([flag, value]) => (value === undefined ? '' : ` ${flag} ${shellQuote(plainLine(value))}`))
    .join('');

/**
 * The line of a route whose spec is kept: why, which spec it is, and the command that changes it. `plan` skips a covered
 * route, so the way to a spec that exists is `plan --refresh`, by the spec's own route. `flags` are those that chose the
 * project of this ingest: without them the printed command would act on another one.
 */
function keptLine(shown: string, { why, specs }: Kept, flags: string, started: string): string {
  const named = specs.map((s) => plainLine(redactText(s.file.endsWith('.md') ? s.relFile : `${s.id} in ${s.relFile}`)));
  // `plan --refresh` takes a route: one that holds a mask or a credential cannot be printed, and a command with the mask names no spec
  const masked = specs.some((s) => holdsMasked(s.frontmatter.route));
  const routes = [...new Set(specs.map((s) => shellQuote(plainLine(s.frontmatter.route))))];
  const update = masked ? ', edit that file: its route holds a credential or a mask, so no command can name it' : `: ${started} plan --refresh ${routes.join(' ')}${flags}`;
  return `skipped: a spec now covers ${shown} (not replaced: ${why}). Kept: ${named.join(', ')}. To update it${update}\n`;
}

/**
 * Each draft the answer holds that no spec covers yet, or that may replace the one that does, checked as the file it would
 * become. The flows of an item are not part of the draft: they are kept apart, for the proposal file (F1, D368). `problems` gets
 * what is wrong with a draft; `covered` is the routes a spec keeps, each with why it is not replaced.
 */
function collectDrafts(
  parsed: ReturnType<typeof PlanAnswerSchema.safeParse>,
  project: IngestProject,
  options: PlanOptions,
  byRoute: Map<string, PlanPackRoute>,
  mark: { who: DraftWho; day: string },
  packDay: string | null,
  problems: Problem[],
  standing: Standing,
): { todo: PlannedDraft[]; covered: Map<string, Kept>; barred: Set<string> } {
  const note = noteFor(mark.who);
  const todo: PlannedDraft[] = [];
  const covered = new Map<string, Kept>();
  const barred = new Set<string>();
  if (!parsed.success || problems.length > 0) return { todo, covered, barred };
  for (const [index, given] of parsed.data.drafts.entries()) {
    const packRoute = byRoute.get(given.route) as PlanPackRoute;
    const stands = standing.get(packRoute.route);
    if (stands !== undefined && 'why' in stands) {
      covered.set(packRoute.route, stands);
      continue;
    }
    const route = project.scrub(packRoute.route);
    const pageAddress = project.scrub(packRoute.url);
    if (holdsCredentialPath(route, new URL(pageAddress).pathname)) {
      barred.add(packRoute.route);
      continue;
    }
    // an agent may read a known secret off a picture of the page, which is not masked: it goes into no spec and no proposal (D427)
    const item = maskedText(given, project.scrub);
    const planned = PlannerOutputSchema.parse(item);
    const reviewed = withFirstReview(draftFromPlannerOutput({ route, url: pageAddress }, { ...planned, flows: [] }, note), item, mark.who, packDay);
    const { draft, queryLeftOut } = atPageAddress(scrubbedDraft(reviewed, project.scrub), pageAddress, project.excludeQuery);
    try {
      checkDraftParses(project, route, draft, options.format, mark);
    } catch (e) {
      problems.push({ index, text: `drafts[${index}]: the spec file would not parse: ${firstLine((e as Error).message)}` });
      continue;
    }
    todo.push({ route, draft, flows: planned.flows, queryLeftOut, ...(stands === undefined ? {} : { replaces: stands }) });
  }
  return { todo, covered, barred };
}

/**
 * Writes the new drafts, then the ones that replace a draft of this run. `done` and `written` are in the order of `todo`, one for
 * one; `refused` is the routes whose draft was changed while the ingest ran.
 */
async function writeAll(
  project: IngestProject,
  options: PlanOptions,
  todo: PlannedDraft[],
  mark: { who: DraftWho; day: string },
): Promise<{ done: PlannedDraft[]; written: WrittenDraft[]; refused: Set<string> }> {
  const fresh = await writeDrafts({
    root: project.root,
    baseURL: project.baseURL,
    specsDir: project.specsDir,
    drafts: todo.filter((t) => t.replaces === undefined),
    who: mark.who,
    day: mark.day,
    ...(options.format !== undefined ? { format: options.format } : {}),
  });
  const done: PlannedDraft[] = [];
  const written: WrittenDraft[] = [];
  const refused = new Set<string>();
  for (const t of todo) {
    const draft = t.replaces === undefined ? (fresh.shift() as WrittenDraft) : await rewriteDraft({ baseURL: project.baseURL, replaces: t.replaces, route: t.route, draft: t.draft, ...mark });
    if (draft === null) refused.add(t.route);
    else {
      done.push(t);
      written.push(draft);
    }
  }
  return { done, written, refused };
}

/** Writes the checked drafts, prints a line for each route of the pack and files the flows of the drafts as proposals. */
async function writeIngested(
  io: Io,
  pack: PlanPack,
  project: IngestProject,
  options: PlanOptions,
  todo: PlannedDraft[],
  left: { covered: Map<string, Kept>; barred: Set<string> },
  mark: { who: DraftWho; day: string },
  target: Awaited<ReturnType<typeof flowsTarget>> | null,
  record: { planDir: string; earlier: Map<string, WrittenRecord> },
): Promise<number> {
  const { done, written, refused } = await writeAll(project, options, todo, mark);
  setOutcome(io, 'plan', { drafted: written.length });
  const redrafted = new Set(done.filter((t) => t.replaces !== undefined).map((t) => t.route));
  const labelOf = new Map(written.map((w) => [w.route, draftLabel(w)]));
  const started = await startedAs(io);
  for (const r of pack.routes) {
    const shown = plainLine(redactText(r.route));
    // a draft was written under the masked route
    const route = project.scrub(r.route);
    const label = labelOf.get(route);
    const changed = refused.has(route) ? todo.find((t) => t.route === route)?.replaces?.spec : undefined;
    const kept = changed === undefined ? left.covered.get(r.route) : { why: NOT_AS_WRITTEN, specs: [changed] };
    if (label !== undefined) io.out(`${redrafted.has(route) ? 'redrafted' : 'drafted'} ${plainLine(label)} (${shown})\n`);
    else if (left.barred.has(r.route)) io.out(`not drafted: ${shown} (${CREDENTIAL_PATH})\n`);
    else io.out(kept === undefined ? `not drafted: ${shown}\n` : keptLine(shown, kept, projectFlags(options), started));
  }
  for (const t of done) {
    const said = `${queryLeftOutLines(t.route, t.queryLeftOut)}${queryKeptLine(t.route, t.draft.frontmatter.url)}`;
    if (said !== '') io.err(said);
  }
  if (written.length > 0) {
    const problem = await recordWritten(record.planDir, project.root, record.earlier, written);
    if (problem !== null) io.err(`warning: ${plainLine(problem)}; a later ingest of this run will not replace these drafts\n`);
  }
  // what the page text of the pack already shows about the flows: said, and never a refusal
  for (const t of done) {
    const packRoute = pack.routes.find((r) => project.scrub(r.route) === t.route);
    if (packRoute !== undefined) for (const line of await flowWarnings(record.planDir, packRoute, t.flows, pack.baseURL)) io.err(line);
  }
  const stamp = stampOf(mark);
  return target?.ok === true ? await proposeFlows({ specsDir: project.specsDir, root: project.root, todo: done, written, stamp, target, left: 'only in the answer file', io }) : 0;
}

/** The mark of a review the drafter stamps: the day and who. */
function stampOf(mark: { who: DraftWho; day: string }): RefreshStamp {
  return { at: mark.day, ...(mark.who.model === undefined ? {} : { model: mark.who.model }), ...(mark.who.harness === undefined ? {} : { harness: mark.who.harness }) };
}

/**
 * `plan --ingest <file>`: checks the answer an agent wrote for a pack (D237) and writes its drafts as `status: draft` specs.
 * `pack.json` is read from the folder the answer is in (`<run>/plan/`). The pack must be of this project: the config and the
 * specs folder it records are the ones `--cwd`/`--config` resolve to, or the command exits 2 naming both. Every draft is
 * checked (a route of the pack, one draft per route, the planner's own limits, and the text of the spec file it would
 * write parses with the spec parser), every problem is listed with its JSON path and nothing is written when there is one.
 * A route or a page whose path holds a credential is not drafted. A route a spec now covers is skipped with the reason, and a file that exists is never overwritten, but for a draft that an
 * earlier ingest of this run wrote and that nobody has changed since (D440). Prints one line per route of the pack.
 * It makes no model call and no browser run.
 */
export async function runPlanIngest(file: string, options: PlanOptions, io: Io, session?: Session): Promise<number> {
  const answerFile = resolve(io.cwd, options.cwd ?? '.', file);
  const readAnswerResult = await readAnswer(answerFile, io);
  if (typeof readAnswerResult === 'number') return readAnswerResult;
  const answer = readAnswerResult.value;

  const readPackResult = await readPack(answerFile, io);
  if (typeof readPackResult === 'number') return readPackResult;
  const pack = readPackResult.value;
  // a refresh pack never reaches the code below, which writes new specs (D333)
  if (pack.kind === 'refresh') {
    const here = async () => {
      const found = await projectOf(pack, io, options, session);
      return typeof found === 'string' ? found : { specs: found.specs, access: found.access, scrub: found.scrub };
    };
    return ingestRefresh({ pack, answer, answerFile, options, io, project: here });
  }

  const project = await projectOf(pack, io, options, session);
  if (typeof project === 'string') return usageError(io, project);

  // an agent may write a route as it was shown to it, redacted: that is the same route
  const byRoute = new Map<string, PlanPackRoute>();
  for (const r of pack.routes) {
    byRoute.set(r.route, r);
    byRoute.set(redactText(r.route), r);
  }
  const problems = answerProblems(answer, pack.routes, byRoute);
  const parsed = PlanAnswerSchema.safeParse(answer);
  const drafter: DraftWho = parsed.success ? parsed.data.drafter : {};
  // the day of the pages the agent read: the UTC day of the pack (the ingest may run days later); a pack of 0.2 has none, and
  // its marks then name the day of the ingest
  const packDay = pack.packedAt === undefined ? null : reviewDay(pack.packedAt);
  const mark = { who: drafter, day: packDay ?? todayUtc() };

  const record = { planDir: dirname(answerFile), earlier: await readWritten(dirname(answerFile)) };
  const answered = parsed.success ? parsed.data.drafts.flatMap((d) => byRoute.get(d.route) ?? []) : [];
  const standing = await standingSpecs(answered, project, record.earlier);
  const { todo, ...left } = collectDrafts(parsed, project, options, byRoute, mark, packDay, problems, standing);
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_ERRORS_SHOWN).map((p) => `\n  ${plainLine(p.text)}`).join('');
    const more = problems.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid plan answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }

  // every check that can refuse the flows runs before the first spec file is written
  const target = todo.some((t) => t.flows.length > 0) ? await flowsTarget(answerFile, stampOf(mark)) : null;
  if (target !== null && !target.ok) return usageError(io, target.message);
  return writeIngested(io, pack, project, options, todo, left, mark, target, record);
}
