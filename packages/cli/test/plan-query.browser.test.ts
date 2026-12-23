import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, page, runCli, tempProject } from './helpers';

// A page that needs its query (`/item?id=1`) through the whole way: `plan` reads it, the draft keeps the address, and `run`
// loads that address. The unit tests cover what goes into `url`; here the browser shows the pages that are asked for.

describe('plan of a page that needs its query', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({ routes: { '/': respond.html(page('<h1>Home</h1>')), '/item': respond.html(page('<h1>Item</h1>')) } });
  });
  afterAll(async () => {
    await site.close();
  });
  beforeEach(() => {
    site.requests.length = 0;
  });

  const project = () => tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440] }) });
  const specsOf = async (cwd: string) => (await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.map((s) => [s.frontmatter.route, s.frontmatter.url]);
  const asked = () => [...new Set(site.requests.map((q) => q.url).filter((url) => url.startsWith('/item')))];

  it('drafts the query into url, and run loads the page with it', async () => {
    const cwd = await project();

    const planned = await runCli(['plan', '/item?id=1', '--no-model'], { cwd });

    expect(planned.code).toBe(0);
    expect(await specsOf(cwd)).toEqual([['/item', '/item?id=1']]);
    site.requests.length = 0;
    const ran = await runCli(['run', '--no-model'], { cwd });
    expect(ran.code).toBe(0);
    expect(asked()).toEqual(['/item?id=1']);
  });

  it('keeps a credential of the query out of the draft and out of what it prints, and the other parameters in', async () => {
    const cwd = await project();

    const planned = await runCli(['plan', '/item?id=1&token=s3cretvalue', '--no-model'], { cwd });

    expect(planned.code).toBe(0);
    expect(await specsOf(cwd)).toEqual([['/item', '/item?id=1']]);
    expect(planned.stderr).toContain("warning: the url of the spec of /item leaves out a parameter of its page's query that holds a credential\n");
    expect(`${planned.stdout}${planned.stderr}`).not.toContain('s3cretvalue');
  });

  it('plan --pack packs one of two addresses of a route and names the other', async () => {
    const cwd = await project();

    const packed = await runCli(['plan', '--pack', '/item?id=1', '/item?id=2'], { cwd });

    expect(packed.code).toBe(0);
    expect(packed.stderr).toContain('warning: skipped /item?id=2: one spec for each route, and /item is planned from /item?id=1\n');
    expect(packed.stderr).toContain('plan --pack: packed 1 route\n');
  });
});
