// The two environments of a CI job (D678): the runs read the one model key of the workflow under the name the config gives it, and
// the app that is started gets no key and no token.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { appEnv, runEnv } from '../src/ci/env';
import { knownSecrets } from '../src/log/secrets';

const config = (apiKeyEnv?: string) => resolveConfig({ baseURL: 'http://localhost:3000', ...(apiKeyEnv ? { model: { apiKeyEnv } } : {}) }, '/repo', null);

describe('runEnv', () => {
  it('gives the key of the workflow the name that the config reads', () => {
    expect(runEnv({ SMOKEJUMPER_API_KEY: 'key-1', PATH: '/bin' }, config('OPENAI_KEY'))).toEqual({ SMOKEJUMPER_API_KEY: 'key-1', OPENAI_KEY: 'key-1', PATH: '/bin' });
  });

  it('keeps a key that has the name already', () => {
    expect(runEnv({ SMOKEJUMPER_API_KEY: 'key-1', OPENAI_KEY: 'key-2' }, config('OPENAI_KEY')).OPENAI_KEY).toBe('key-2');
  });

  // GitHub sets a variable from a secret that does not exist to an empty text
  it('takes an empty variable for one that is not set', () => {
    expect(runEnv({ SMOKEJUMPER_API_KEY: 'key-1', OPENAI_KEY: '' }, config('OPENAI_KEY')).OPENAI_KEY).toBe('key-1');
    expect(runEnv({ SMOKEJUMPER_API_KEY: '' }, config('OPENAI_KEY')).OPENAI_KEY).toBeUndefined();
  });

  it('does not change the environment it is given', () => {
    const env = { SMOKEJUMPER_API_KEY: 'key-1' };
    runEnv(env, config('OPENAI_KEY'));
    expect(env).toEqual({ SMOKEJUMPER_API_KEY: 'key-1' });
  });

  it('has the key masked in what a run writes', () => {
    const settled = config('OPENAI_KEY');
    expect(knownSecrets(settled, runEnv({ SMOKEJUMPER_API_KEY: 'key-1' }, settled))).toContain('key-1');
  });
});

describe('appEnv', () => {
  it('leaves out what a step uses to reach the steps after it, and the tokens of the runner', () => {
    const env = {
      GITHUB_ENV: '/e', GITHUB_PATH: '/p', GITHUB_OUTPUT: '/o', GITHUB_STATE: '/s', GITHUB_STEP_SUMMARY: '/m', GH_TOKEN: 't',
      ACTIONS_RUNTIME_TOKEN: 't', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't', ACTIONS_ID_TOKEN_REQUEST_URL: 'u', GITHUB_SHA: 'abc', CI: 'true',
    };
    expect(appEnv(env, config())).toEqual({ GITHUB_SHA: 'abc', CI: 'true' });
  });

  it('leaves out the keys and the token, and keeps the rest', () => {
    const env = { SMOKEJUMPER_API_KEY: 'a', OPENAI_KEY: 'b', GITHUB_TOKEN: 'c', SMOKEJUMPER_HEADERS: 'x: d', PATH: '/bin', PORT: '4321' };
    expect(appEnv(env, config('OPENAI_KEY'))).toEqual({ PATH: '/bin', PORT: '4321' });
    expect(Object.keys(env)).toHaveLength(6);
  });
});
