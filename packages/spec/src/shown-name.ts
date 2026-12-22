// How a message may name a key of the config. A key written as `key:value` without the space is one key, so its text may be a
// secret: every message that names a key or a sign-in of the config goes through here (D428).

/** A key that is likely `key:value` written without the space, so its text may be a secret. */
export const LOOKS_LIKE_A_PAIR = /[\s:=]/;

/** A key of the file as a message may name it. */
export const shownName = (name: string): string => (LOOKS_LIKE_A_PAIR.test(name) ? '(not shown)' : name);

/** A setting's path as a message may name it: every part of it, as a part above the last may be the pair. */
export const shownPath = (path: readonly PropertyKey[]): string => path.map((part) => shownName(String(part))).join('.');
