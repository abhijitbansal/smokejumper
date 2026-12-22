import { basename, dirname, join } from 'node:path';
import { jsonPath, redactDeep } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import type { Scrub } from '../provenance/known-secrets';
import { plainLine } from '../text';
import type { PlanOptions } from './plan';
import { PlanRefreshAnswerSchema, type PlanPack } from './plan-answer';
import { maskedText } from './plan-scrub';
import { refreshSpecs } from './review-refresh';
import { folderAmong, usageError, writeRunFiles } from './run-files';
import { validateSpecUpdates } from './spec-refresh-answer';
import { PROPOSALS_FILE } from './spec-refresh-write';

const MAX_ERRORS_SHOWN = 50;

interface Project {
  specs: Spec[];
  /** the config sends a header or basic auth now (`SMOKEJUMPER_HEADERS` of the ingest's environment included, D356) */
  access: boolean;
  /** the known secrets of this run out of a text */
  scrub: Scrub;
}

export interface RefreshIngestInput {
  pack: PlanPack;
  /** the answer as JSON.parse read it, not yet redacted */
  answer: unknown;
  answerFile: string;
  options: PlanOptions;
  io: Io;
  /** the project check of `plan --ingest` (the config and the specs folder the pack was built for), or the reason it is not of this one */
  project: () => Promise<Project | string>;
}

/** The problems of the answer's shape, one line each with its JSON path. */
function shapeProblems(answer: unknown): string[] {
  const parsed = PlanRefreshAnswerSchema.safeParse(answer);
  if (parsed.success) return [];
  return parsed.error.issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys' ? issue.keys.map((key) => `${jsonPath([...issue.path, key])}: unknown key`) : [`${jsonPath(issue.path)}: ${issue.message}`],
  );
}

/** What an accepted answer holds: the updates and who drafted them. */
interface CheckedAnswer {
  updates: Extract<ReturnType<typeof validateSpecUpdates>, { ok: true }>['updates'];
  drafter: Extract<ReturnType<typeof PlanRefreshAnswerSchema.safeParse>, { success: true }>['data']['drafter'];
}

/** The answer, redacted and checked as a whole (the shape, then each update against the specs the pack offered); an exit code, after saying what is wrong, when it is not valid. */
function checkAnswer(
  answer: unknown,
  pack: RefreshIngestInput['pack'],
  answerFile: string,
  io: Io,
): CheckedAnswer | number {
  const redacted = redactDeep(answer);
  const offered = pack.refreshable ?? [];
  const record = typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted) ? (redacted as { specUpdates?: unknown }) : undefined;
  const updates = validateSpecUpdates(record?.specUpdates, offered);
  const problems = [...shapeProblems(redacted), ...(updates.ok ? [] : updates.errors)];
  const parsed = PlanRefreshAnswerSchema.safeParse(redacted);
  if (problems.length > 0 || !parsed.success || !updates.ok) {
    const shown = problems.slice(0, MAX_ERRORS_SHOWN).map((p) => `\n  ${plainLine(p)}`).join('');
    const more = problems.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid plan answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  return { updates: updates.updates, drafter: parsed.data.drafter };
}

/** Writes `spec-proposals.json` into the run folder. A failed write after specs changed says so, with the way to write it. */
async function storeProposals(io: Io, runDir: string, proposals: string, changed: readonly string[]): Promise<number> {
  const unstored = (): void => {
    if (changed.length === 0) return;
    const count = `${changed.length} spec ${changed.length === 1 ? 'file' : 'files'}`;
    io.err(`error: spec-proposals.json was not written, but ${count} already changed in your repository: ${changed.map(plainLine).join(', ')}; run the same smokejumper plan --ingest command again to write it (its specs then say "already up to date")\n`);
  };
  try {
    const written = await writeRunFiles(runDir, '', [[PROPOSALS_FILE, proposals]]);
    if (!written.ok) {
      unstored();
      return usageError(io, written.message);
    }
  } catch (e) {
    unstored();
    throw e;
  }
  return 0;
}

/**
 * `plan --ingest <answer>` for a refresh pack (D333): the same updates as the review pass (`refreshSpecs`), from a pack the user
 * built with `plan --refresh`. It never writes a new spec. The answer is redacted first: an update is free text that ends in a
 * committed file. Then it is checked as a whole (the shape, then each update against the specs the pack offered), and nothing is
 * written on a problem; then the project check; then the specs are planned and written and `spec-proposals.json` goes into the run
 * folder the pack is in (never into the `runDir` the pack names: `pack.json` is a file a person can edit).
 */
export async function ingestRefresh(input: RefreshIngestInput): Promise<number> {
  const { pack, answer, answerFile, options, io } = input;
  if (options.format !== undefined) return usageError(io, '--format cannot be used with a refresh pack: a refresh rewrites specs that exist and writes no new one');
  const folder = dirname(answerFile);
  if (basename(folder) !== 'plan') return usageError(io, `a refresh answer belongs in <run>/plan/, beside its pack.json: ${plainLine(answerFile)} is in ${plainLine(folder)}`);
  const runDir = dirname(folder);

  const checked = checkAnswer(answer, pack, answerFile, io);
  if (typeof checked === 'number') return checked;
  const { updates, drafter } = checked;

  const project = await input.project();
  if (typeof project === 'string') return usageError(io, project);
  // a name that is a folder would make the write fail after the spec files were rewritten: refuse it first
  const folderName = await folderAmong(runDir, [PROPOSALS_FILE]);
  if (folderName !== null) return usageError(io, `${plainLine(join(runDir, folderName))} is a folder; smokejumper cannot replace it with a file`);

  const { proposals, changed } = await refreshSpecs({
    dir: runDir,
    evidenceAt: pack.packedAt as string,
    source: 'plan',
    // the pack's `access` (the pages were read with a header or basic auth) and the config now both make every update a proposal (D356)
    packed: { refreshable: pack.refreshable ?? [], project: { configPath: pack.configPath, specsDir: pack.specsDir }, ...(pack.access === true ? { access: true as const } : {}) },
    specs: project.specs,
    access: project.access,
    // an agent may read a known secret off a picture of a page: it goes into no spec and no proposal (D427); the id stays, to match
    updates: updates.map((update) => ({ ...maskedText(update, project.scrub), specId: update.specId })),
    reviewer: drafter,
    io,
    options,
  });
  if (proposals === null) return 0;
  return storeProposals(io, runDir, proposals, changed);
}
