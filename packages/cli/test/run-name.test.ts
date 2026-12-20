import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUN_NAME_RULE } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runBaseline } from '../src/commands/baseline';
import { prepareCrawl } from '../src/commands/crawl';
import { runPlan } from '../src/commands/plan';
import { prepareRun } from '../src/commands/run';
import { runHost, runNameFrom } from '../src/commands/run-name';
import { fakeIo } from './fake-io';

afterEach(() => vi.restoreAllMocks());

describe('runHost', () => {
  // the computer gets a made-up name: this holds on every computer and never reads the real one
  it('gives the computer name when runIdHost is on and null when it is off', () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Build-Box-7.example.test');
    expect(runHost({ runIdHost: true })).toBe('Build-Box-7.example.test');
    expect(runHost({ runIdHost: false })).toBeNull();
  });
});

describe('a group name that has the shape of a run id with a computer name', () => {
  it('is refused from --run-id, with the rule that names both shapes', () => {
    const name = '20261219-221500-dev-mbp-a1b2';
    expect(runNameFrom({ runId: name }, {})).toEqual({ error: `--run-id "${name}": ${RUN_NAME_RULE}` });
    expect(RUN_NAME_RULE).toContain('<computer>');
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
    expect(f.stderr()).toBe('error: --run-id only applies together with --pack: plan writes specs, and only a pack is a run\n');
  });

  it('SMOKEJUMPER_RUN_ID without --pack is ignored, even when it is not a valid name (control: the command goes on to its own error)', async () => {
    const f = fakeIo(await makeTempDir('sj-name-'), { SMOKEJUMPER_RUN_ID: 'Not A Name' });
    expect(await runPlan([], { all: true }, f.io)).toBe(2);
    expect(f.stderr()).not.toContain('SMOKEJUMPER_RUN_ID');
    expect(f.stderr()).toContain('smokejumper.config');
  });
});
