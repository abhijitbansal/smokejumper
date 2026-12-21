/**
 * The line the terminal prints where a file is made that is meant to be sent (the copy of a run, a zip): the receiver sees the screens
 * of the app, and for a run that was signed in, what the signed-in session saw. One text for every place, so no layout says less.
 */
import type { AuthStates, Report } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';

/** Whether a run was signed in, or `'unknown'` for a report that was written before it was recorded. */
export type SignedIn = boolean | 'unknown';

/**
 * Whether the run that just ended used a sign-in: headers or basic auth were sent, a crawl signed in, a logout path was held back
 * because of that, or a pass of a spec with `auth` ran. A configured `auth` that nothing used is not one.
 */
export function ranSignedIn(report: Report, specs: readonly Spec[]): boolean {
  const withAuth = new Set(specs.filter((s) => s.frontmatter.auth !== undefined).map((s) => s.id));
  const specSignedIn = report.pages.some((p) => p.specId !== undefined && p.skipped === undefined && withAuth.has(p.specId));
  return carriedAccess(report) || specSignedIn;
}

/**
 * The `signedIn` of a run (D424): yes when its report shows a sign-in (`ranSignedIn`) or when a pass was handed a saved one,
 * which opens a context with it at once. A run that crashed records only what it finished, so with a sign-in to use and
 * neither of the two it is not known, and the key is left out: never no.
 */
export function signedInKey(report: Report, specs: readonly Spec[], run: { opened: boolean; lostWithSignIn: boolean }): { signedIn?: boolean } {
  if (run.opened || ranSignedIn(report, specs)) return { signedIn: true };
  return run.lostWithSignIn ? {} : { signedIn: false };
}

/** `states`, with `opened` true once one of them was handed to a pass. */
export function watchSignIn<T extends AuthStates>(states: T): { states: T; opened: () => boolean } {
  let isOpened = false;
  const storageStatePath = async (name: string): Promise<string> => {
    const path = await states.storageStatePath(name);
    isOpened = true;
    return path;
  };
  return { states: { ...states, storageStatePath }, opened: () => isOpened };
}

function carriedAccess({ run }: Report): boolean {
  return run.httpAccess === true || run.crawlAuth !== undefined || run.safety !== undefined;
}

/** What the report says of the sign-in of its run (`run.signedIn`, 0.4; an older report can only say yes). */
export function wasSignedIn(report: Report): SignedIn {
  if (report.run.signedIn === true || carriedAccess(report)) return true;
  return report.run.signedIn === false ? false : 'unknown';
}

/** One plain line, no line break: a note for any run, a warning where the screens may show an account. `what` is the file as the line calls it. */
export function screensLine(what: 'copy' | 'zip', signedIn: SignedIn): string {
  const seen = `shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.`;
  if (signedIn === 'unknown') return `warning: it is not known whether this run was signed in. If it was, the ${what} ${seen}`;
  return signedIn ? `warning: this run was signed in, so the ${what} ${seen}` : `note: this ${what} shows the screens of your app. Look at it before you send it.`;
}
