import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { COPY, renderHtml } from '@smokejumper/report';
import { runSetupOf } from '../src/provenance/run-setup';
import { report } from '../../report/test/helpers';

/**
 * The sentences of "How this run was set up" that say why a report holds no git facts and names no config file are checked here
 * against what the CLI writes: `openRunFolder` and `buildRunReport` of `commands/shared.ts` read git for neither a crawl of another address
 * (`anonymous`) nor a crawl with no config file (`noConfig`), and `runConfigOf` names a config file for a project run only.
 */
const ROOT = '/work/project';
const FILE = `${ROOT}/smokejumper.config.yaml`;
const config = resolveConfig({ baseURL: 'http://localhost:3000' }, ROOT, FILE);
const READ = { git: { commit: 'a'.repeat(40), branch: 'main', dirty: false, changedFiles: 0 } };

describe('what the report holds for the runs that the sentences of the Run setup speak of', () => {
  it('names the config file and holds git for a run of the project', () => {
    const setup = runSetupOf({ config, env: {}, gitRead: READ });
    expect(setup.config.file).toBe('smokejumper.config.yaml');
    expect(setup.git).toMatchObject({ commit: 'a'.repeat(40) });
  });

  it.each([
    ['a crawl of an address that is not the project\'s baseURL', { anonymous: true, noConfig: false }],
    ['a crawl with no config file of its own', { anonymous: false, noConfig: true }],
  ])('names no config file and holds no git for %s', (_name, scope) => {
    const setup = runSetupOf({ config, env: {}, gitRead: null, ...scope }); // `openRunFolder` reads no git for either, so `gitRead` is null
    expect(setup.config.file).toBeNull();
    expect(setup.git).toBeUndefined();
  });

  it('says so of git in the words of the page, for both', () => {
    expect(COPY.setup.gitNone).toContain("an address that is not the project's baseURL");
    expect(COPY.setup.gitNone).toContain('a crawl with no config file of its own');
  });

  // the page tells the two apart by what each stores: a crawl of another address keeps no `baseURL`
  it.each([
    ['a crawl with no config file of its own', { noConfig: true }, 'No config file: the defaults'],
    ['a crawl of an address that is not the project\'s baseURL', { anonymous: true }, COPY.setup.configNotNamed],
  ])('says of the config file of %s what is true of it', (_name, scope, words) => {
    const setup = runSetupOf({ config: resolveConfig({ baseURL: 'http://localhost:3000' }, ROOT, null), env: {}, gitRead: null, ...scope });
    const html = renderHtml({ ...report([]), run: { ...report([]).run, config: setup.config } });
    expect(/<div data-fact="config-file"><dt>Config file<\/dt><dd>([\s\S]*?)<\/dd>/.exec(html)?.[1]?.replace(/&#39;/g, "'")).toBe(words);
  });

  it('gives the state `set` to concurrency with the machine value, and to the address: no fixed default to compare with', () => {
    const states = Object.fromEntries(runSetupOf({ config, env: {}, gitRead: null }).config.settings.map((s) => [s.key, s.state]));
    expect(states['concurrency']).toBe('set');
    expect(states['baseURL']).toBe('set');
    expect(COPY.setup.stateKey).toContain('it has no fixed default');
    expect(COPY.setup.stateKey).not.toContain('set in the config'); // the machine's own value is set by nobody in the config
  });
});
