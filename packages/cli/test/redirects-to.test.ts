// The sign-ins that `redirectsTo` of a spec may name (D571): those of the config's `auth`, and `none`.
import { describe, expect, it } from 'vitest';
import { prepareCrawl } from '../src/commands/crawl';
import { prepareRun } from '../src/commands/run';
import { fakeIo } from './fake-io';
import { configYaml, tempProject } from './helpers';

const BASE = 'http://localhost:3000';
const project = (redirectsTo: string): Promise<string> =>
  tempProject({
    'smokejumper.config.yaml': configYaml({ baseURL: BASE, framework: 'generic', auth: { admin: { storageState: 'a.json' } } }),
    'smokejumper/specs/page.md': `---\nroute: /page\npurpose: test\nstatus: approved\nredirectsTo:\n${redirectsTo}---\n`,
  });
const SAID = 'smokejumper/specs/page.md names "nobody" in redirectsTo, which is not in config.auth. Accepted names: admin, none';

describe('the sign-ins of redirectsTo', () => {
  it('run refuses a name the config does not hold', async () => {
    const f = fakeIo(await project('  nobody: /home\n'));

    expect(await prepareRun({}, f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: ${SAID}\n`);
  });

  it('run takes the names of the config and none (positive control)', async () => {
    const f = fakeIo(await project('  admin: /admin\n  none: /welcome\n'));

    const prepared = await prepareRun({}, f.io);

    expect([typeof prepared, f.stderr()]).toEqual(['object', '']);
  });

  it('a crawl says which name matches no visit, and goes on', async () => {
    const f = fakeIo(await project('  nobody: /home\n'));

    const prepared = await prepareCrawl(BASE, {}, f.io);

    expect([typeof prepared, f.stderr()]).toEqual(['object', `warning: ${SAID}\n`]);
  });
});
