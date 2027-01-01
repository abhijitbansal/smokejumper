// `auth.<name>.env` (0.10.0): the environment variables that a sign-in script reads. They are named so that a command can say which one
// is missing before it runs the script, and so that their values can be masked.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfigFile, resolveConfig } from '../src/index';

const resolve = (user: object) => resolveConfig({ baseURL: 'http://x', auth: { user } }, '/r', null).auth.user;
const SCRIPT = { storageState: '.auth/user.json', setup: 'auth.setup.mjs' };

describe('auth.<name>.env', () => {
  it('keeps the names in their order', () => {
    expect(resolve({ ...SCRIPT, env: ['USER_PW', '_user2'] })).toEqual({ ...SCRIPT, env: ['USER_PW', '_user2'] });
  });

  it('is absent when the config does not write it', () => {
    expect(resolve(SCRIPT)).toEqual(SCRIPT);
  });

  it.each([
    ['an empty list', [], 'must list one or more environment variables'],
    ['a name that starts with a digit', ['2FA'], 'must be the name of an environment variable'],
    ['a name with a dash', ['A-B'], 'must be the name of an environment variable'],
    ['an empty name', [''], 'must be the name of an environment variable'],
    ['a value written as ${...}', ['${USER_PW}'], 'must be the name of an environment variable'],
    ['a text in place of a list', 'USER_PW', 'expected array'],
  ])('refuses %s, naming the setting', (_what, env, says) => {
    const act = () => resolve({ ...SCRIPT, env });
    expect(act).toThrow('invalid config key "auth.user.env');
    expect(act).toThrow(says);
  });

  it('refuses a list beside no script, and says what to do for a saved sign-in', () => {
    expect(() => resolve({ storageState: '.auth/user.json', env: ['USER_PW'] })).toThrow(
      'invalid config key "auth.user.env": needs setup, for only the sign-in script reads these. Delete env to use smokejumper auth from-chrome',
    );
  });

  // a message about a missing variable prints its name, which here would be the password
  it('refuses a name that comes from the environment, without the value', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sj-auth-env-'));
    try {
      const file = join(dir, 'smokejumper.config.yaml');
      await writeFile(file, 'baseURL: http://x\nauth:\n  user:\n    storageState: s.json\n    setup: a.mjs\n    env: ["${USER_PW}"]\n');
      const error = await loadConfigFile(file, { USER_PW: 'hunter2secret' }).catch((e: Error) => e);
      expect(String(error)).toContain('invalid config key "auth.user.env": write the name of the variable, without ${...}');
      expect(String(error)).not.toContain('hunter2secret');
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
