/**
 * The line the terminal prints where a file is made that is meant to be sent (the copy of a run, a zip): the receiver sees the screens
 * of the app, and for a run that was signed in, what the signed-in session saw. One text for every place, so no layout says less.
 */
import type { Report } from '@smokejumper/core';

/** Whether the report says the run was signed in: headers or basic auth were sent, a crawl signed in, or the config has a sign-in. */
export function wasSignedIn(report: Report): boolean {
  const { run } = report;
  const configured = run.config?.settings.some((s) => (s.key === 'auth' || s.key.startsWith('auth.')) && s.state !== 'default') === true;
  return run.httpAccess === true || run.crawlAuth !== undefined || run.safety !== undefined || configured;
}

/** One plain line, no line break: a note for any run, a warning for a run that was signed in. `what` is the file as the line calls it. */
export function screensLine(what: 'copy' | 'zip', signedIn: boolean): string {
  return signedIn
    ? `warning: this run was signed in, so the ${what} shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.`
    : `note: this ${what} shows the screens of your app. Look at it before you send it.`;
}
