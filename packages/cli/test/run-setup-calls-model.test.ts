// H7: a command that makes no model client does not read the model key, so its report does not list the key variable among the
// environment the run read. `baseline` and a crawl make no client (a crawl builds none, and `baseline` turns the model off); a run does.
// The setup of a report is tested through `runSetupOf`, the function `makeReport` calls, with what `callsModelOf` says of each command.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { callsModelOf, runSetupOf } from '../src/provenance/run-setup';

const KEY = 'SMOKEJUMPER_API_KEY';
const config = resolveConfig({ baseURL: 'http://localhost:3000' }, '/tmp/project', null);
const envNames = (callsModel: boolean | undefined): readonly string[] =>
  runSetupOf({ config, env: { [KEY]: 'a-key' }, gitRead: null, flags: [], ...(callsModel === undefined ? {} : { callsModel }) }).config.env;

describe('the key variable is listed only for a command that makes a model client (L7, H7)', () => {
  it('lists the variable when the key is set and the command calls a model', () => {
    expect(envNames(true)).toEqual([KEY]);
    expect(envNames(undefined)).toEqual([KEY]);
  });

  it('lists nothing for a command that calls no model, though the key is set', () => {
    expect(envNames(false)).toEqual([]);
  });

  it.each([
    ['run', { mode: 'run' as const, opts: {} }, true],
    ['run --no-model', { mode: 'run' as const, opts: { model: false } }, false],
    ['crawl (builds no model client)', { mode: 'crawl' as const, opts: {} }, false],
    ['baseline over the specs (recordBaseline sets model: false)', { mode: 'run' as const, opts: { model: false, judge: false } }, false],
    ['baseline --crawl (recordBaseline sets model: false)', { mode: 'crawl' as const, opts: { model: false, judge: false } }, false],
  ])('%s: callsModel is %s', (_name, args, expected) => {
    expect(callsModelOf(args)).toBe(expected);
    // what the report of that command holds, from the one function that makes it
    expect(envNames(callsModelOf(args))).toEqual(expected ? [KEY] : []);
  });
});
