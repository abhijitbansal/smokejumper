/**
 * The bounds of what a run records of its own setup (v0.4 design, section 3): the config snapshot and the names of the
 * uncommitted files. The schema bounds the lengths of the lists and nothing about text: redaction can make a text longer, so a
 * bound on text in the schema could refuse a report at the end of a run. `buildReport` redacts every text and only then cuts it
 * (`capText` does both, in that order), and cuts each list to the bound the schema holds, so the parse cannot fail on these keys.
 */
import { capText } from './redact';
import type { RunConfig, RunGit, RunGitFile } from './types';

/** The limits of `run.screens` and `run.excluded`: the writer cuts to them before the report is parsed. */
export const MAX_RUN_SCREENS = 50;
export const MAX_EXCLUDED_PATTERNS = 100;
export const MAX_EXCLUDED_PATHS = 50;

export const MAX_CONFIG_SETTINGS = 200;
export const MAX_CONFIG_FLAGS = 100;
export const MAX_CONFIG_ENV = 100;
export const MAX_GIT_FILES = 30;
/** The most characters of one text of the snapshot (a setting value, a flag value, a file name, a path); the note of a cut is more. */
export const MAX_RUN_TEXT_CHARS = 200;
/** The two characters of `git status --porcelain`: index and work tree. */
export const GIT_FILE_STATUS = /^[ MADRCUT?!]{2}$/;

/** The limits of `run.asked` and of `run.config.settings[].items` (D419). */
export const MAX_ASKED_SPECS = 300;
export const MAX_ASKED_FLOWS = 30;
export const MAX_ASKED_STEPS = 60;
export const MAX_ASKED_INVARIANTS = 60;
export const MAX_ASKED_IGNORES = 100;
export const MAX_ASKED_TEXT_CHARS = 300;
/** The most characters of all texts of `run.asked`; a spec past it keeps its id, route, status and digest only. */
export const MAX_ASKED_TOTAL_CHARS = 500_000;
export const MAX_SETTING_ITEMS = 200;

const cut = (text: string): string => capText(text, MAX_RUN_TEXT_CHARS);

export function boundedConfig(config: RunConfig): RunConfig {
  return {
    file: config.file === null ? null : cut(config.file),
    settings: config.settings.slice(0, MAX_CONFIG_SETTINGS).map((s) => ({ key: cut(s.key), value: cut(s.value), state: s.state, ...(s.default === undefined ? {} : { default: cut(s.default) }) })),
    flags: config.flags.slice(0, MAX_CONFIG_FLAGS).map((f) => ({ name: cut(f.name), value: cut(f.value) })),
    env: config.env.slice(0, MAX_CONFIG_ENV).map(cut),
  };
}

/**
 * `git` with its files cut: a status of git only, at most `MAX_GIT_FILES`, each path redacted then cut. What is not listed, a file
 * with a status git never gives and a file past the bound, is added to `moreFiles`, so the count stays whole. A `moreFiles` that
 * is not a count of at least one is ignored, and one with no `files` beside it is dropped.
 */
export function boundedGit(git: RunGit): RunGit {
  const { files, moreFiles, ...rest } = git;
  if (files === undefined) return rest;
  const listed = files
    .filter((f: RunGitFile) => GIT_FILE_STATUS.test(f.status))
    .slice(0, MAX_GIT_FILES)
    .map((f) => ({ status: f.status, path: cut(f.path) }));
  const given = Number.isInteger(moreFiles) && (moreFiles as number) > 0 ? (moreFiles as number) : 0;
  const more = given + (files.length - listed.length);
  return { ...rest, files: listed, ...(more > 0 ? { moreFiles: more } : {}) };
}
