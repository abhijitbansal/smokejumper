// A state name that every object answers to (`constructor`, `__proto__`) is no auth state of a config that does not list it.
import { describe, expect, it } from 'vitest';
import { createAuthStates } from '../src/auth';

const states = createAuthStates(
  { auth: { user: { storageState: '.auth/user.json' } }, root: '/nowhere' },
  { browser: {} as never, baseURL: 'http://127.0.0.1:1' },
);

const unknown = (name: string): string => `unknown auth state "${name}"; accepted names (config.auth keys): user`;

describe('an auth state name that the config does not list', () => {
  it.each(['constructor', '__proto__', 'toString', 'nobody'])('"%s" is refused by every read of its entry', async (name) => {
    // optional in the interface, present here: a missing method would throw nothing and fail this
    expect(() => states.hasSetup?.(name)).toThrow(unknown(name));
    await expect(states.storageStatePath(name)).rejects.toThrow(unknown(name));
    await expect(states.refresh(name)).rejects.toThrow(unknown(name));
  });

  it('control: a listed name is read', () => {
    expect(states.hasSetup?.('user')).toBe(false);
  });
});

// `key:value` written without the space is one name, so a secret can stand in it
describe('the accepted names of an auth state that looks like a key and its value', () => {
  const pair = createAuthStates(
    { auth: { 'user:S3CRETVALUE': { storageState: 's' }, admin: { storageState: 'a' } }, root: '/nowhere' },
    { browser: {} as never, baseURL: 'http://127.0.0.1:1' },
  );

  it('are listed without that name', async () => {
    const said = await pair.storageStatePath('nobody').then(
      () => 'no error',
      (e: unknown) => (e as Error).message,
    );

    expect(said).toBe('unknown auth state "nobody"; accepted names (config.auth keys): (not shown), admin (a name with a space, ":" or "=" may hold a secret)');
  });
});
