// The values of the variables that `auth.<name>.env` names are secrets (0.10.0): an account page shows the email of its user and may show
// more, and the text of a page is saved with a run, sent to a model and uploaded by the Action.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { credentialSecrets, knownSecrets } from '../src/log/secrets';
import { scrubberFor } from '../src/provenance/known-secrets';

const entry = (env: string[]) => ({ storageState: 's.json', setup: 'a.mjs', env });
const config = resolveConfig({ baseURL: 'http://x', auth: { user: entry(['USER_EMAIL', 'USER_PW']), admin: entry(['ADMIN_PW', 'NOT_SET']) } }, '/r', null);
const env = { USER_EMAIL: 'ci@example.test', USER_PW: 'long-password-1', ADMIN_PW: 'other-password-2', NOT_SET: '', HOME: '/home/someone' };

describe.each([
  ['knownSecrets', knownSecrets],
  ['credentialSecrets', credentialSecrets],
])('%s', (_name, secretsOf) => {
  it('holds the value of every variable that a sign-in names, and of no other', () => {
    expect(secretsOf(config, env).sort()).toEqual(['CI@EXAMPLE.TEST', 'ci@example.test', 'long-password-1', 'other-password-2']);
  });
});

describe('a text that holds them', () => {
  const scrub = scrubberFor(knownSecrets(config, { USER_EMAIL: 'ci@example.test', USER_PW: 'hunter2', ADMIN_PW: 'eight-ch' }));

  it('is masked from 8 characters on', () => {
    expect(scrub('signed in as ci@example.test with eight-ch')).toBe('signed in as REDACTED with REDACTED');
  });

  // many apps store an email in lower case and show it so
  it('is masked when the app shows the email in lower case', () => {
    const lower = scrubberFor(knownSecrets(config, { USER_EMAIL: 'CI.Bot@Example.test' }));
    expect(lower('CI.Bot@Example.test is ci.bot@example.test')).toBe('REDACTED is REDACTED');
  });

  // a menu of the account in capitals: the text of a page is read as it is shown
  it('is masked when the app shows the email in capitals', () => {
    const upper = scrubberFor(knownSecrets(config, { USER_EMAIL: 'ci@example.test' }));
    expect(upper('Hello CI@EXAMPLE.TEST')).toBe('Hello REDACTED');
  });

  // pasted into the box of GitHub with a space or a line break around it; the app cuts that off
  it.each(['long-password-1 ', ' long-password-1', '  long-password-1\n'])('is masked without the white space around the secret %j', (value) => {
    const trimmed = scrubberFor(knownSecrets(config, { USER_PW: value }));
    expect(trimmed('pw=long-password-1.')).toBe('pw=REDACTED.');
  });

  // the limit that docs/config.md and docs/action.md name beside the variables
  it('keeps a value under 8 characters', () => {
    expect(scrub('pw hunter2')).toBe('pw hunter2');
  });
});
