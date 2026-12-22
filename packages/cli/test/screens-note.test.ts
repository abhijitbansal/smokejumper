/** What the terminal says about the screens of a copy or a zip, from what the report records of the run. */
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { screensLine, wasSignedIn } from '../src/screens-note';

const report = (run: Partial<Report['run']>): Report => ({ run: { ...run } }) as Report;

const UNKNOWN =
  'warning: it is not known whether this run was signed in. If it was, the copy shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.';
const PLAIN_NOTE = 'note: this copy shows the screens of your app. Look at it before you send it.';
const SIGNED = 'warning: this run was signed in, so the copy shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.';

const configured = { file: 'smokejumper.config.yaml', settings: [{ key: 'auth.user', value: 'set', state: 'set' }], flags: [], env: [] } as unknown as Report['run']['config'];

describe('the line on the screens', () => {
  it.each<[string, Partial<Report['run']>, string]>([
    ['a run that records that it was not signed in', { signedIn: false }, PLAIN_NOTE],
    ['a configured sign-in that nothing used', { signedIn: false, config: configured }, PLAIN_NOTE],
    ['a run that records that it was signed in', { signedIn: true }, SIGNED],
    ['an older report of a run that sent headers or basic auth', { httpAccess: true }, SIGNED],
    ['an older report of a crawl that signed in', { crawlAuth: 'user' }, SIGNED],
    ['an older report of a run that held a logout path back', { safety: { skippedPaths: ['/logout'], more: 0 } }, SIGNED],
    ['an older report that says nothing', {}, UNKNOWN],
    ['an older report whose config had a sign-in', { config: configured }, UNKNOWN],
  ])('for %s', (_name, run, expected) => {
    expect(screensLine('copy', wasSignedIn(report(run)))).toBe(expected);
  });
});
