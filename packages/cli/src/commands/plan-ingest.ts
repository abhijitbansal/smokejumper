import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { draftFromPlannerOutput, PlannerOutputSchema, type DraftSpecResult } from '@smokejumper/ai';
import { redactText } from '@smokejumper/core';
import { appendSpecEntries, loadConfig, loadSpecs, parseSpec, parseSpecsYaml, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { parsePlanPack, PlanAnswerSchema, type PlanPack, type PlanPackRoute } from './plan-answer';
import type { PlanOptions } from './plan';
import { routeCovered } from './plan-pages';
import { draftEntry, draftFormat, draftLabel, draftText, SPECS_YAML_FILE, writeDrafts, type DraftFormat } from './plan-write';
import { ingestRefresh } from './plan-refresh-ingest';
import { notJson, readRunFile } from './run-files';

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
async function projectOf(pack: PlanPack, io: Io, options: PlanOptions): Promise<{ specsDir: string; root: string; specs: Spec[]; baseURL: string } | string> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const config = await loadConfig(cwd, options.config);
  if (config === null) return `no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init`;
  const specsDir = resolve(config.root, config.specsDir);
  const here = config.file ?? ''; // as `plan --pack` records it
  if (pack.configPath !== here) return `this pack was built for ${plainLine(pack.configPath)}; the current project is ${plainLine(here)}`;
  if (pack.specsDir !== specsDir) return `this pack was built for the specs folder ${plainLine(pack.specsDir)}; the current project writes to ${plainLine(specsDir)}`;
  const loaded = await loadSpecs(specsDir, config.root);
  for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${err.message}\n`);
  return { specsDir, root: config.root, specs: loaded.specs, baseURL: pack.baseURL };
}

/** Throws when the spec a draft becomes does not parse: a `.md` file as today, a YAML draft as the entry of a specs file. */
function checkDraftParses(
  project: { specsDir: string; root: string; baseURL: string },
  route: string,
  draft: DraftSpecResult,
  format: DraftFormat | undefined,
): void {
  const { baseURL, specsDir, root } = project;
  if (draftFormat(draft, format) === 'md') {
    parseSpec(draftText(baseURL, route, draft), join(specsDir, 'draft.md'), specsDir);
    return;
  }
  const file = join(specsDir, SPECS_YAML_FILE);
  const text = appendSpecEntries('', [{ id: 'draft', entry: draftEntry(baseURL, route, draft) }], file);
  const [error] = parseSpecsYaml(text, file, root).errors;
  if (error !== undefined) throw error;
}

/**
 * `plan --ingest <file>`: checks the answer an agent wrote for a pack (D237) and writes its drafts as `status: draft` specs.
 * `pack.json` is read from the folder the answer is in (`<run>/plan/`). The pack must be of this project: the config and the
 * specs folder it records are the ones `--cwd`/`--config` resolve to, or the command exits 2 naming both. Every draft is
 * checked (a route of the pack, one draft per route, the planner's own limits, and the text of the spec file it would
 * write parses with the spec parser), every problem is listed with its JSON path and nothing is written when there is one.
 * A route a spec now covers is skipped, a file that exists is never overwritten. Prints one line per route of the pack.
 * It makes no model call and no browser run.
 */
export async function runPlanIngest(file: string, options: PlanOptions, io: Io): Promise<number> {
  const answerFile = resolve(io.cwd, options.cwd ?? '.', file);
  let answerText: string;
  try {
    answerText = await readFile(answerFile, 'utf8');
  } catch (e) {
    return usageError(io, `cannot read ${plainLine(answerFile)}: ${firstLine((e as Error).message)}`);
  }
  let answer: unknown;
  try {
    answer = JSON.parse(answerText);
  } catch (e) {
    return usageError(io, `${plainLine(answerFile)} ${notJson(answerText, e)}`);
  }

  const packFile = join(dirname(answerFile), 'pack.json');
  let packText: string;
  try {
    // a run folder may be a downloaded artifact or a hand edit (D270): a regular file of at most 20 MB, never through a link
    packText = await readRunFile(dirname(answerFile), 'pack.json');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return usageError(io, `no pack.json beside ${plainLine(answerFile)}: write the answer where "smokejumper plan --pack" says (<run>/plan/answer.json)`);
    }
    return usageError(io, `cannot read ${plainLine(packFile)}: ${firstLine((e as Error).message)}`);
  }
  let rawPack: unknown;
  try {
    rawPack = JSON.parse(packText);
  } catch (e) {
    return usageError(io, `${plainLine(packFile)} ${notJson(packText, e)}`);
  }
  const read = parsePlanPack(rawPack);
  if ('error' in read) return usageError(io, `${plainLine(packFile)}${read.error.startsWith(':') ? '' : ' '}${read.error}`);
  const { pack } = read;
  // a refresh pack never reaches the code below, which writes new specs (D333)
  if (pack.kind === 'refresh') {
    const here = async () => {
      const found = await projectOf(pack, io, options);
      return typeof found === 'string' ? found : { specs: found.specs };
    };
    return ingestRefresh({ pack, answer, answerFile, options, io, project: here });
  }

  const project = await projectOf(pack, io, options);
  if (typeof project === 'string') return usageError(io, project);

  // an agent may write a route as it was shown to it, redacted: that is the same route
  const byRoute = new Map<string, PlanPackRoute>();
  for (const r of pack.routes) {
    byRoute.set(r.route, r);
    byRoute.set(redactText(r.route), r);
  }
  const problems = answerProblems(answer, pack.routes, byRoute);
  const parsed = PlanAnswerSchema.safeParse(answer);
  const note = noteFor(parsed.success ? parsed.data.drafter : {});

  // each draft the answer holds that no spec covers yet, checked as the file it would become
  const todo: Array<{ route: string; draft: ReturnType<typeof draftFromPlannerOutput> }> = [];
  const covered = new Set<string>();
  if (parsed.success && problems.length === 0) {
    for (const [index, item] of parsed.data.drafts.entries()) {
      const packRoute = byRoute.get(item.route) as PlanPackRoute;
      if (routeCovered(project.specs, project.baseURL, packRoute.route)) {
        covered.add(packRoute.route);
        continue;
      }
      const draft = draftFromPlannerOutput({ route: packRoute.route, url: packRoute.url }, PlannerOutputSchema.parse(item), note);
      try {
        checkDraftParses(project, packRoute.route, draft, options.format);
      } catch (e) {
        problems.push({ index, text: `drafts[${index}]: the spec file would not parse: ${firstLine((e as Error).message)}` });
        continue;
      }
      todo.push({ route: packRoute.route, draft });
    }
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_ERRORS_SHOWN).map((p) => `\n  ${plainLine(p.text)}`).join('');
    const more = problems.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid plan answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }

  const written = await writeDrafts({
    specsDir: project.specsDir,
    root: project.root,
    baseURL: project.baseURL,
    drafts: todo,
    ...(options.format !== undefined ? { format: options.format } : {}),
  });
  const labelOf = new Map(written.map((w) => [w.route, draftLabel(w)]));
  for (const r of pack.routes) {
    const shown = plainLine(redactText(r.route));
    const label = labelOf.get(r.route);
    io.out(label !== undefined ? `drafted ${plainLine(label)} (${shown})\n` : covered.has(r.route) ? `skipped: a spec now covers ${shown}\n` : `not drafted: ${shown}\n`);
  }
  return 0;
}
