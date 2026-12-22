// How a message may name a key of the config. A key written as `key:value` without the space is one key, so its text may be a
// secret: every message that names a key or a sign-in of the config goes through here (D428).

import { ConfigError } from './errors';

/** A key that is likely `key:value` written without the space, so its text may be a secret. */
export const LOOKS_LIKE_A_PAIR = /[\s:=]/;
const NOT_SHOWN = '(not shown)';

/** A key of the file as a message may name it. */
export const shownName = (name: string): string => (LOOKS_LIKE_A_PAIR.test(name) ? NOT_SHOWN : name);

/** A setting's path as a message may name it: every part of it, as a part above the last may be the pair. */
export const shownPath = (path: readonly PropertyKey[]): string => path.map((part) => shownName(String(part))).join('.');

/** `message`, which says at its end, once, why when it does not show a name. Every message with a name of `shownName` goes through it. */
export const sayingWhy = (message: string): string => (message.includes(NOT_SHOWN) ? `${message} (a name with a space, ":" or "=" may hold a secret)` : message);

/** What `read` gives; a `ConfigError` of it says why it does not show a name (`sayingWhy`). */
export function withReasons<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    const message = sayingWhy(e.message);
    throw message === e.message ? e : new ConfigError(message);
  }
}
