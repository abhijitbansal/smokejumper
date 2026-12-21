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
    const clean = known.reduce((out, secret) => out.split(secret).join(REDACTED), text);
    return home === null ? clean : clean.replace(home, '~');
  };
}

/** A home directory shorter than 3 characters (`/`, `~`) would empty every path, so it is not one. */
const MIN_HOME_LENGTH = 3;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What may stand just before a home path, or just after it, when it is a name: a path, name or host character. A home such as `/app`
// or `/root` is also the end of `https://example.com/app`, of `apps/root/page.tsx` and of a branch `feat/root/menu` (F11).
const NAME_CHAR = '-A-Za-z0-9._~%@+';

/**
 * The home directories as one pattern, the longest first, each with its trailing separator dropped, written with `/` or `\`. A home
 * path is one only where it stands as a path of its own: not after a path, name or host character (or a separator), and followed by a
 * separator or the end of the name (`/Users/alice2` is not `/Users/alice`). Null when there is none.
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
  return new RegExp(`(?<![${NAME_CHAR}/\\\\])(?:${alternatives.join('|')})(?![${NAME_CHAR}])`, 'g');
}
