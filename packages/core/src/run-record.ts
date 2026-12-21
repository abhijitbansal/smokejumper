/**
 * The bounds of what a run records of its own setup (v0.4 design, section 3): the config snapshot and the names of the
 * uncommitted files. The schema bounds the lengths of the lists and nothing about text: redaction can make a text longer, so a
 * bound on text in the schema could refuse a report at the end of a run. `buildReport` redacts every text and only then cuts it
 * (`capText` does both, in that order), and cuts each list to the bound the schema holds, so the parse cannot fail on these keys.
 */
import { capText } from './redact';
import type { AskedSpec, RunAsked, RunConfig, RunGit, RunGitFile, RunSetting } from './types';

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

/** The entries of a list setting, each with its own cut (D419); what is past the limit is counted. */
function boundedItems(setting: RunSetting): Pick<RunSetting, 'items' | 'moreItems'> {
  if (setting.items === undefined) return {};
  const items = setting.items.slice(0, MAX_SETTING_ITEMS).map((item) => capText(item, MAX_ASKED_TEXT_CHARS));
  const more = (setting.moreItems ?? 0) + setting.items.length - items.length;
  return { items, ...(more > 0 ? { moreItems: more } : {}) };
}

const boundedSetting = (s: RunSetting): RunSetting => ({
  key: cut(s.key),
  value: cut(s.value),
  state: s.state,
  ...(s.default === undefined ? {} : { default: cut(s.default) }),
  ...boundedItems(s),
});

export function boundedConfig(config: RunConfig): RunConfig {
  return {
    file: config.file === null ? null : cut(config.file),
    settings: config.settings.slice(0, MAX_CONFIG_SETTINGS).map(boundedSetting),
    flags: config.flags.slice(0, MAX_CONFIG_FLAGS).map((f) => ({ name: cut(f.name), value: cut(f.value) })),
    env: config.env.slice(0, MAX_CONFIG_ENV).map(cut),
  };
}

type AskedTexts = Pick<AskedSpec, 'flows' | 'invariants' | 'ignores'>;

/** The address, the sign-in and the duplicate counting of a spec, the texts cut. A spec that keeps no text keeps these, as it keeps its budgets. */
const askedReach = (spec: AskedSpec, text: (value: string) => string): Pick<AskedSpec, 'url' | 'auth' | 'crossOrigin'> => ({
  ...(spec.url === undefined ? {} : { url: text(spec.url) }),
  ...(spec.auth === undefined ? {} : { auth: text(spec.auth) }),
  ...(spec.crossOrigin === true ? { crossOrigin: true as const } : {}),
});

const fits = (spec: AskedSpec): boolean =>
  spec.cut !== true &&
  spec.flows.length <= MAX_ASKED_FLOWS &&
  spec.flows.every((flow) => flow.steps.length <= MAX_ASKED_STEPS) &&
  spec.invariants.length <= MAX_ASKED_INVARIANTS &&
  spec.ignores.length <= MAX_ASKED_IGNORES;

/** The texts of a spec, redacted and cut; null when a list of it is longer than a report holds: a short list would read as a change. */
function askedTexts(spec: AskedSpec, text: (value: string) => string): AskedTexts | null {
  if (!fits(spec)) return null;
  return {
    flows: spec.flows.map((f) => ({ id: text(f.id), steps: f.steps.map(text), ...(f.expect === undefined ? {} : { expect: text(f.expect) }) })),
    invariants: spec.invariants.map(text),
    ignores: spec.ignores.map((i) => ({ check: text(i.check), pattern: text(i.pattern), ...(i.reason === undefined ? {} : { reason: text(i.reason) }) })),
  };
}

const charsOf = (texts: AskedTexts): number =>
  [
    ...texts.flows.flatMap((f) => [f.id, ...f.steps, f.expect ?? '']),
    ...texts.invariants,
    ...texts.ignores.flatMap((i) => [i.check, i.pattern, i.reason ?? '']),
  ].reduce((sum, value) => sum + value.length, 0);

/**
 * `run.asked` cut to the limits the schema holds (D419): each text redacted and then cut. A spec whose lists are too long, or whose
 * texts would pass the total of the report, keeps no text and says `cut`; its digest still tells a change, and its numbers (screen
 * sizes, budgets) stay. Also how a comparison bounds the `run.asked` of an earlier report, with room for the note of a cut.
 */
export function boundedAsked(asked: RunAsked, textMax = MAX_ASKED_TEXT_CHARS, totalMax = MAX_ASKED_TOTAL_CHARS): RunAsked {
  const text = (value: string): string => capText(value, textMax);
  let used = 0;
  const specs = asked.specs.slice(0, MAX_ASKED_SPECS).map((spec): AskedSpec => {
    const head = {
      id: text(spec.id),
      route: text(spec.route),
      run: spec.run,
      status: spec.status,
      ...(spec.viewports === undefined ? {} : { viewports: spec.viewports.slice(0, MAX_RUN_SCREENS) }),
      ...(spec.budgets === undefined ? {} : { budgets: spec.budgets }),
      ...askedReach(spec, text),
      digest: text(spec.digest),
    };
    const texts = askedTexts(spec, text);
    const size = texts === null ? 0 : charsOf(texts);
    if (texts === null || used + size > totalMax) return { ...head, flows: [], invariants: [], ignores: [], cut: true };
    used += size;
    return { ...head, ...texts };
  });
  return { specs, more: asked.more + asked.specs.length - specs.length };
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
