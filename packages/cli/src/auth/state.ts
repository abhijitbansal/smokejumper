// Which origins a new sign-in keeps, the state cut to them, and the lines the `auth` commands print about it.
import type { StorageState } from '@smokejumper/core';
import { isOrigin } from '@smokejumper/spec';
import { plainLine, redactTyped } from '../text';
import { cookiesOf } from './chrome-attach';

export const ORIGIN_RULE = 'must be an http(s) origin with no path, such as https://app.example.com';

/** The origin of baseURL first, then each extra origin once, each as `URL.origin`. */
export function keptOrigins(baseURL: string, extra: readonly string[]): { origins: string[] } | { error: string } {
  const refused = extra.find((origin) => !isOrigin(origin));
  if (refused !== undefined) return { error: `--origin "${plainLine(redactTyped(refused))}" ${ORIGIN_RULE}` };
  return { origins: [...new Set([baseURL, ...extra].map((url) => new URL(url).origin))] };
}

/** A new state: cookies cut by cookiesOf, and only the `origins` entries of a kept origin, each whole (IndexedDB too). */
export function cutState(state: StorageState, origins: readonly string[]): StorageState {
  return {
    cookies: cookiesOf(state.cookies, origins),
    origins: state.origins.filter((entry) => origins.includes(entry.origin)),
  };
}

/** `indexedDB` is in what `storageState({ indexedDB: true })` returns, not in Playwright's type of it. */
const databases = (entry: object): number => (entry as { indexedDB?: unknown[] }).indexedDB?.length ?? 0;

/** Whether the state holds a cookie, a localStorage entry or an IndexedDB database. */
export function hasSignIn(state: StorageState): boolean {
  return state.cookies.length > 0 || state.origins.some((entry) => entry.localStorage.length > 0 || databases(entry) > 0);
}

const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `saved auth state "user" to .auth/user.json: 12 cookies, 2 origins with localStorage (kept origins: https://a, https://b)` */
export function savedLine(name: string, file: string, state: StorageState, origins: readonly string[]): string {
  const stored = state.origins.filter((entry) => entry.localStorage.length > 0).length;
  const counts = `${counted(state.cookies.length, 'cookie')}, ${counted(stored, 'origin')} with localStorage`;
  return `saved auth state "${plainLine(name)}" to ${plainLine(file)}: ${counts} (kept origins: ${origins.join(', ')})`;
}

export const emptyStateSentence = (origins: readonly string[], source: 'chrome' | 'window'): string =>
  source === 'chrome'
    ? `no cookies or localStorage for ${origins.join(', ')} in Chrome: sign in there, then run this again`
    : `no cookies or localStorage for ${origins.join(', ')} when the window closed: sign in before you close it`;
