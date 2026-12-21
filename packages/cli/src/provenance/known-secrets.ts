import { REDACTED } from '@smokejumper/core';
import { MIN_SECRET_LENGTH } from '../log/events';

/** Text with every known secret of the session replaced. */
export type Scrub = (text: string) => string;

/**
 * Replaces each of `secrets` (the values `knownSecrets` collects: header values, the password, the model key) by `REDACTED`,
 * longest first, as the run log does. A value shorter than `MIN_SECRET_LENGTH` is left alone: it would be found inside other words.
 * This is the first of three steps on a text of the run's setup; `buildReport` then redacts it by shape and last cuts it, so a
 * secret that no shape knows is gone before a cut can split it. It is for the free-text slots of a report only (a setting, a flag, a
 * file name, the branch): a value that a schema holds to a list of words must never go through it.
 */
export function scrubberFor(secrets: readonly string[]): Scrub {
  const known = [...new Set(secrets)].filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  if (known.length === 0) return (text) => text;
  return (text) => known.reduce((out, secret) => out.split(secret).join(REDACTED), text);
}
