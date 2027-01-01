/**
 * Chromium's `--host-resolver-rules` for every browser of the tests: every host name fails to resolve, except the loopback
 * names. `blockNonLoopback` is a route, and Playwright routes neither the later hops of a redirect nor WebSockets, so a
 * page on a loopback server could still send the browser to an outside host. With this rule such a request fails in the
 * browser (`ERR_NAME_NOT_RESOLVED`) before any lookup leaves the machine (D385).
 *
 * `*.localhost` is excluded as well: the tests use `www.localhost`, which Chromium resolves to loopback by itself.
 * An address that is written as a number is not a name; a route (`blockNonLoopback`) stops a page that is opened on one.
 */
export const LOOPBACK_ONLY_RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE *.localhost , EXCLUDE 127.0.0.1 , EXCLUDE ::1 , EXCLUDE [::1]';

/** The browser argument that holds `LOOPBACK_ONLY_RESOLVER_RULES`. */
export const LOOPBACK_ONLY_ARG = `--host-resolver-rules=${LOOPBACK_ONLY_RESOLVER_RULES}`;
