import { describe, expect, it } from 'vitest';
import { withoutProtocolLog } from '../src/debug-env';

describe('withoutProtocolLog', () => {
  it.each([
    [['auth', 'from-chrome', 'user'], {}],
    [['--cwd', 'app', 'auth', 'login', 'user'], {}],
    [['run'], { DEBUG: 'pw:protocol', DEBUG_FILE: '/tmp/x' }],
    [['run', '--spec', 'authx'], { DEBUG: 'pw:protocol', DEBUG_FILE: '/tmp/x' }],
    [[], { DEBUG: 'pw:protocol', DEBUG_FILE: '/tmp/x' }],
  ])('withoutProtocolLog(%j) leaves %j of DEBUG and DEBUG_FILE', (argv, left) => {
    const env: Record<string, string | undefined> = { DEBUG: 'pw:protocol', DEBUG_FILE: '/tmp/x', PATH: '/bin' };

    withoutProtocolLog(argv, env);

    expect(env).toEqual({ ...left, PATH: '/bin' });
  });

  it.each([
    [['auth', 'from-chrome', 'user'], { PATH: '/bin' }],
    [['run'], { PWDEBUG: '1', PATH: '/bin' }],
  ])('withoutProtocolLog(%j) leaves %j of PWDEBUG', (argv, left) => {
    const env: Record<string, string | undefined> = { PWDEBUG: '1', PATH: '/bin' };

    withoutProtocolLog(argv, env);

    expect(env).toEqual(left);
  });
});
