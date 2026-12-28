// The `ci` block: what `run --ci` does (D610). What a project writes there is checked like every other setting: an unknown
// key or value is an error that says what is accepted, so a typing mistake cannot switch a check off unseen.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFile, resolveConfig } from '../src/index';

const resolve = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);
const IDS = 'overflow, duplicate-requests, console, failed-requests, a11y, broken-links, vitals, perf, security, layout, content, page-basics, outside-links, keyboard';
const CHECKS_MESSAGE = `invalid config key "ci.checks": must be all, or a list of one or more check ids: ${IDS}`;

describe('resolveConfig ci', () => {
  it.each([
    ['left out', {}],
    ['an empty block', { ci: {} }],
  ])('runs every check on the changed pages without a model when the block is %s', (_name, config) => {
    expect(resolve(config).ci).toEqual({ checks: 'all', scope: 'changed', ai: 'off' });
  });

  it('keeps what the block says', () => {
    expect(resolve({ ci: { checks: ['console', 'overflow'], scope: 'all', ai: 'on' } }).ci).toEqual({ checks: ['console', 'overflow'], scope: 'all', ai: 'on' });
  });

  it('rejects an unknown key, listing the accepted ones', () => {
    expect(() => resolve({ ci: { scop: 'all' } })).toThrow('unknown config key "ci.scop"; accepted keys: checks, scope, ai');
  });

  it.each([
    [{ checks: 'some' }, `${CHECKS_MESSAGE} (got "some")`],
    [{ checks: [] }, CHECKS_MESSAGE],
    [{ checks: ['overflow', 'perfs'] }, CHECKS_MESSAGE],
    [{ checks: true }, CHECKS_MESSAGE],
    [{ scope: 'diff' }, 'invalid config key "ci.scope": must be one of changed, all (got "diff")'],
    [{ ai: 'auto' }, 'invalid config key "ci.ai": must be one of off, on (got "auto")'],
    [{ ai: true }, 'invalid config key "ci.ai": must be one of off, on'],
  ])('rejects %j, saying what is accepted', (ci, message) => {
    expect(() => resolve({ ci })).toThrow(message);
  });

  it.each([[[]], ['off']])('rejects a block that is %j', (ci) => {
    expect(() => resolve({ ci })).toThrow(/invalid config key "ci"/);
  });
});

describe('the ci block of a YAML file', () => {
  const folders: string[] = [];
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
  });

  // YAML 1.2 reads a bare `on` or `off` as text, and the documented block is written without quotes
  it.each(['on', 'off'] as const)('takes `ai: %s` without quotes', async (ai) => {
    const folder = await mkdtemp(join(tmpdir(), 'sj-ci-config-'));
    folders.push(folder);
    const file = join(folder, 'smokejumper.config.yaml');
    await writeFile(file, `baseURL: http://x\nci:\n  checks: [console]\n  scope: all\n  ai: ${ai}\n`);
    expect((await loadConfigFile(file)).ci).toEqual({ checks: ['console'], scope: 'all', ai });
  });
});
