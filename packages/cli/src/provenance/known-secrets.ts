import { REDACTED } from '@smokejumper/core';
import { MIN_SECRET_LENGTH } from '../log/events';
import { secretForms } from '../log/secrets';

/** Text with every known secret of the session replaced. */
export type Scrub = (text: string) => string;

/**
 * Replaces each of `secrets` (the values `knownSecrets` collects: header values, the password, the model key; also the part of a header
 * value after its scheme word and the percent-encoded form of each, `secretForms`) by `REDACTED`, longest first, as the run log does.
 * A value shorter than `MIN_SECRET_LENGTH` is left alone: it would be found inside other words. Then the home directory of the user
 * (`homes`: the values of `HOME` and `USERPROFILE`) is written as `~`, so a path typed in a setting or a flag does not name the user (S7).
 * This is the first of three steps on a text of the run's setup; `buildReport` then redacts it by shape and last cuts it, so a
 * secret that no shape knows is gone before a cut can split it. It is for the free-text slots of a report only (a setting, a flag, a
 * file name, the branch): a value that a schema holds to a list of words must never go through it.
 */
export function scrubberFor(secrets: readonly string[], homes: readonly string[] = []): Scrub {
  const known = secretForms(secrets).filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  const home = homePattern(homes);
  if (known.length === 0 && home === null) return (text) => text;
  return (text) => {
    const whole = known.reduce((out, secret) => out.split(secret).join(REDACTED), text);
    const clean = known.reduce(maskCutSecret, whole);
    return home === null ? clean : clean.replace(home, (match, ...rest: unknown[]) => (standsAlone(clean, rest[0] as number, match) ? '~' : match));
  };
}

/** What a text that was cut ends in: `...` (a message), `…` (a name, with or without the note of what was cut), a last line `[truncated]` (a page text). */
const CUT_MARKS = ['...', '…', '\n[truncated]'] as const;

/**
 * `text` with the first part of `secret` masked where it stands right before a cut mark: a text that was cut inside the value no
 * longer holds the whole of it (D424). A part of at least `MIN_SECRET_LENGTH` characters is one; the longest before a mark is taken.
 */
function maskCutSecret(text: string, secret: string): string {
  const head = secret.slice(0, MIN_SECRET_LENGTH);
  let out = '';
  let done = 0;
  for (let at = text.indexOf(head); at !== -1; at = text.indexOf(head, Math.max(at + 1, done))) {
    let part = 0;
    for (let length = head.length; length < secret.length && text[at + length - 1] === secret[length - 1]; length += 1) {
      if (CUT_MARKS.some((mark) => text.startsWith(mark, at + length))) part = length;
    }
    if (part === 0) continue;
    out += `${text.slice(done, at)}${REDACTED}`;
    done = at + part;
  }
  return done === 0 ? text : `${out}${text.slice(done)}`;
}

/** A home directory shorter than 3 characters (`/`, `~`) would empty every path, so it is not one. */
const MIN_HOME_LENGTH = 3;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What may stand just before a home path, or just after it, when it is a name: a path, name or host character, or a letter or a digit
// of any script. A home such as `/app` or `/root` is also the end of `https://example.com/app`, of `apps/root/page.tsx` and of a
// branch `feat/root/menu` (F11).
const NAME_CHAR = '-A-Za-z0-9._~%@+\\p{L}\\p{N}';
const SEPARATORS = '/\\\\';
const NAME_OR_SEPARATOR = new RegExp(`[${NAME_CHAR}${SEPARATORS}]`, 'u');
// the forms in which an absolute path still stands as a path of its own when a separator or a name character comes before it (R11):
// after `file://`, after `..` parts (`../../Users/me`), after `//` at the start of a text, and after a flag (`-c`) or an `@`
const AFTER_FILE_SCHEME = /(?:^|[^-A-Za-z0-9._~%@+:])file:\/\/\/?$/iu;
const AFTER_PARENT_PARTS = new RegExp(`(?:^|[^${NAME_CHAR}${SEPARATORS}])(?:\\.{1,2}[${SEPARATORS}])*\\.\\.$`, 'u');
const AFTER_DOUBLE_SEPARATOR = new RegExp(`(?:^|[^${NAME_CHAR}${SEPARATORS}:])[${SEPARATORS}]$`, 'u');
const AFTER_FLAG_OR_AT = new RegExp(`(?:^|[^${NAME_CHAR}${SEPARATORS}])(?:-[A-Za-z]|@)$`, 'u');
// a Vite dev server serves a file outside its root as `/@fs/<absolute path>` (`/@fs/Users/me/app/a.ts`, `/@fs/C:/Users/me/a.ts`)
const AFTER_VITE_FS = /\/@fs\/?$/u;

/** Whether `home` has one part only (`/app`, `/root`, as in a container): after `..`, `@` or a flag that is an ordinary folder name. */
const isOnePart = (home: string): boolean => (home.match(/[\\/]/g) ?? []).length < 2;

/** Whether the home path `home` that starts at `offset` of `text` stands as a path of its own, by what comes before it. */
function standsAlone(text: string, offset: number, home: string): boolean {
  const before = text.slice(0, offset);
  const last = before.at(-1);
  if (last === undefined) return true;
  if (!NAME_OR_SEPARATOR.test(last)) return true;
  if (AFTER_FILE_SCHEME.test(before) || AFTER_VITE_FS.test(before)) return true;
  return !isOnePart(home) && [AFTER_PARENT_PARTS, AFTER_DOUBLE_SEPARATOR, AFTER_FLAG_OR_AT].some((form) => form.test(before));
}

/**
 * The home directories as one pattern, the longest first, each with its trailing separator dropped, written with `/` or `\`. A home
 * path is one only where it stands as a path of its own (`standsAlone`) and is followed by a separator or the end of the name
 * (`/Users/alice2` is not `/Users/alice`). Null when there is none.
 */
function homePattern(homes: readonly string[]): RegExp | null {
  const forms = new Set<string>();
  for (const home of homes) {
    const trimmed = home.replace(/[\\/]+$/, '');
    if (trimmed.length < MIN_HOME_LENGTH) continue;
    forms.add(trimmed);
    forms.add(trimmed.replaceAll('\\', '/'));
  }
  if (forms.size === 0) return null;
  const alternatives = [...forms].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`(?:${alternatives.join('|')})(?![${NAME_CHAR}])`, 'gu');
}
