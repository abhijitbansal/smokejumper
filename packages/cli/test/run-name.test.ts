import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUN_NAME_RULE } from '@smokejumper/core';
import { ConfigError } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runBaseline } from '../src/commands/baseline';
import { prepareCrawl } from '../src/commands/crawl';
import { runPlan } from '../src/commands/plan';
import { prepareRun } from '../src/commands/run';
import { runNameFrom, runUser } from '../src/commands/run-name';
import { fakeIo } from './fake-io';

afterEach(() => vi.restoreAllMocks());

/** The process gets a made-up user and computer: these hold on every computer and no test reads a real name. */
const named = (user = 'Pat.Tester') => {
  vi.spyOn(os, 'hostname').mockReturnValue('Build-Box-7.example.test');
  return vi.spyOn(os, 'userInfo').mockReturnValue({ username: user } as ReturnType<typeof os.userInfo>);
};

describe('runUser', () => {
  it('gives the user name, not the computer name, when runIdHost is on and null when it is off', () => {
    named();
    expect(runUser({ runIdHost: true }, {})).toBe('Pat.Tester');
    expect(runUser({ runIdHost: false }, {})).toBeNull();
  });

  // a container may run with a user id that the password file does not know: Node then throws
  it('gives null, with no error, when the user id has no entry in the password file', () => {
    vi.spyOn(os, 'userInfo').mockImplementation(() => {
      throw Object.assign(new Error('uv_os_get_passwd returned ENOENT'), { code: 'ERR_SYSTEM_ERROR' });
    });
    expect(runUser({ runIdHost: true }, {})).toBeNull();
  });

  // owner ruling of 2026-12-20 (L4): SMOKEJUMPER_RUN_ID_HOST=0 leaves the name out for any run, config or not, and beats the config (D374)
  describe('SMOKEJUMPER_RUN_ID_HOST', () => {

    it('0 leaves the name out although the config has runIdHost on', () => {
      named();
      expect(runUser({ runIdHost: true }, { SMOKEJUMPER_RUN_ID_HOST: '0' })).toBeNull();
    });

    it('0 with runIdHost off is also null (the two agree)', () => {
      named();
      expect(runUser({ runIdHost: false }, { SMOKEJUMPER_RUN_ID_HOST: '0' })).toBeNull();
    });

    it('unset changes nothing: the config decides, default on (control)', () => {
      named();
      expect(runUser({ runIdHost: true }, { SMOKEJUMPER_RUN_ID_HOST: undefined })).toBe('Pat.Tester');
      expect(runUser({ runIdHost: false }, {})).toBeNull();
    });

    it('an empty value is unset: the config decides, as for SMOKEJUMPER_RUN_ID (a templated CI value left blank)', () => {
      named();
      expect(runUser({ runIdHost: true }, { SMOKEJUMPER_RUN_ID_HOST: '' })).toBe('Pat.Tester');
      expect(runUser({ runIdHost: false }, { SMOKEJUMPER_RUN_ID_HOST: '' })).toBeNull();
    });

    it.each(['1', 'false', 'true', ' 0', '00', ' '])('%j is an error that lists the accepted values', (value) => {
      named();
      expect(() => runUser({ runIdHost: true }, { SMOKEJUMPER_RUN_ID_HOST: value })).toThrow(
        `SMOKEJUMPER_RUN_ID_HOST "${value}": the accepted values are 0 (leave your user name out of the run id), empty or unset (the config's runIdHost decides, default on)`,
      );
    });

    it('an invalid value is an error whatever the config says', () => {
      expect(() => runUser({ runIdHost: false }, { SMOKEJUMPER_RUN_ID_HOST: 'yes' })).toThrow(ConfigError);
    });
  });
});

describe('a group name that has the shape of a run id with a name in it', () => {
  it('is refused from --run-id, with the rule that names both shapes', () => {
    const name = '20261219-221500-dev-mbp-a1b2';
    expect(runNameFrom({ runId: name }, {})).toEqual({ error: `--run-id "${name}": ${RUN_NAME_RULE}` });
    expect(RUN_NAME_RULE).toContain('<user>');
  });
});

describe('runNameFrom', () => {
  it.each([
    [{ runId: 'pr-42' }, {}, { name: 'pr-42' }],
    [{}, { SMOKEJUMPER_RUN_ID: 'nightly' }, { name: 'nightly' }],
    [{ runId: 'pr-42' }, { SMOKEJUMPER_RUN_ID: 'nightly' }, { name: 'pr-42' }],
    [{ runId: 'pr-42' }, { SMOKEJUMPER_RUN_ID: '../x' }, { name: 'pr-42' }], // a flag that is given is the only value read
    [{}, {}, { name: undefined }],
    [{}, { SMOKEJUMPER_RUN_ID: '' }, { name: undefined }],
    [{ runId: '' }, {}, { error: `--run-id "": ${RUN_NAME_RULE}` }],
    [{ runId: 'latest' }, {}, { error: `--run-id "latest": ${RUN_NAME_RULE}` }],
    [{}, { SMOKEJUMPER_RUN_ID: '../x' }, { error: `SMOKEJUMPER_RUN_ID "../x": ${RUN_NAME_RULE}` }],
    [{ runId: 'a\nb' }, {}, { error: `--run-id "a b": ${RUN_NAME_RULE}` }],
  ])('%j with env %j gives %j', (options, env, expected) => {
    expect(runNameFrom(options, env)).toEqual(expected);
  });
});

describe('a bad run name stops the command before the config is read', () => {
  // an empty temp directory: without the check each command would fail on the missing config or the URL instead
  it('run', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'));
    expect(await prepareRun({ runId: 'Bad Name' }, f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: --run-id "Bad Name": ${RUN_NAME_RULE}\n`);
  });

  it('crawl, from the environment', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'), { SMOKEJUMPER_RUN_ID: '20261213-101500-a1b2' });
    expect(await prepareCrawl('http://127.0.0.1:1', {}, f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: SMOKEJUMPER_RUN_ID "20261213-101500-a1b2": ${RUN_NAME_RULE}\n`);
  });

  it('baseline', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'));
    expect(await runBaseline({ runId: '..' }, f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: --run-id "..": ${RUN_NAME_RULE}\n`);
  });

  it('plan --pack', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'));
    expect(await runPlan([], { all: true, pack: true, runId: 'latest.txt' }, f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: --run-id "latest.txt": ${RUN_NAME_RULE}\n`);
  });
});

describe('plan takes a run name only with --pack', () => {
  it('--run-id without --pack exits 2', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'));
    expect(await runPlan([], { all: true, runId: 'pr-42' }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --run-id only applies together with --pack or --refresh: plan writes specs, and only a pack or a refresh pack is a run\n');
  });

  it('SMOKEJUMPER_RUN_ID without --pack is ignored, even when it is not a valid name (control: the command goes on to its own error)', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'), { SMOKEJUMPER_RUN_ID: 'Not A Name' });
    expect(await runPlan([], { all: true }, f.io)).toBe(2);
    expect(f.stderr()).not.toContain('SMOKEJUMPER_RUN_ID');
    expect(f.stderr()).toContain('smokejumper.config');
  });
});
