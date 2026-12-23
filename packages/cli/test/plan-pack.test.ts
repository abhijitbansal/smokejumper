import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { PlanPack } from '../src/commands/plan-answer';
import { leftOutPageLine, onePagePerRoute, renderPlanPackMarkdown, writePackRoutes } from '../src/commands/plan-pack';
import type { PlannedPage } from '../src/commands/plan-pages';

// What `plan --pack` makes of the pages it has read, without a browser: one page for each route, and the links of each.

const HOST = 'http://shop.test';
const at = (path: string): string => `${HOST}${path}`;
const planned = (address: string, links: string[] = [], route = new URL(at(address)).pathname): PlannedPage => ({
  route,
  page: { url: at(address), pathname: route, title: 'Page', ariaSnapshot: '- main', links: links.map((l) => at(l)) },
});

describe('onePagePerRoute', () => {
  const addressesOf = (result: ReturnType<typeof onePagePerRoute>) => ({ kept: result.kept.map((p) => p.page.url), leftOut: result.leftOut });

  it('keeps the first address of a route and names each other one', () => {
    expect(addressesOf(onePagePerRoute([planned('/item?id=1'), planned('/item?id=2'), planned('/about'), planned('/item')]))).toEqual({
      kept: [at('/item?id=1'), at('/about')],
      leftOut: [
        { route: '/item', address: '/item?id=2', kept: '/item?id=1' },
        { route: '/item', address: '/item', kept: '/item?id=1' },
      ],
    });
  });

  it('names nothing when two requests ended on one address', () => {
    expect(addressesOf(onePagePerRoute([planned('/about'), planned('/about')]))).toEqual({ kept: [at('/about')], leftOut: [] });
  });

  it('keeps every page of routes that differ', () => {
    expect(addressesOf(onePagePerRoute([planned('/about'), planned('/about/')])).leftOut).toEqual([]);
  });

  // the line goes through the filter of a spec's url (F13): only a plain parameter is printed
  const scrub = (text: string): string => text.replaceAll('hunter2', 'REDACTED');

  it('names the address that was left out with its plain parameters only', () => {
    const line = leftOutPageLine({ route: '/item', address: '/item?id=2&token=s3cretvalue', kept: '/item?ref=hunter2&tab=a' }, scrub, []);
    expect(line).toBe('warning: skipped /item?id=2: one spec for each route, and /item is planned from /item?tab=a\n');
  });

  it('says that two addresses differ only in a part it does not show', () => {
    const line = leftOutPageLine({ route: '/item', address: '/item?id=1&data=token%3Ds3cretvalue', kept: '/item?id=1&token=other' }, scrub, []);
    expect(line).toBe('warning: skipped another address of /item: one spec for each route, and /item is planned from /item?id=1; the two differ only in a part that is not shown\n');
  });

  it('masks a credential that stands in the path', () => {
    const line = leftOutPageLine({ route: '/item', address: '/item;sid=s3cretvalue?id=2', kept: '/item' }, scrub, []);
    expect(line).toBe('warning: skipped /item;sid=REDACTED?id=2: one spec for each route, and /item is planned from /item\n');
  });
});

describe('the links of a plan pack', () => {
  const written = async (pages: PlannedPage[]) => {
    const runDir = await makeTempDir('sj-plan-pack-');
    await mkdir(join(runDir, 'plan'), { recursive: true });
    const routes = await writePackRoutes(runDir, pages, HOST);
    return { runDir, routes, links: routes.map((r) => r.links), leftOut: routes.map((r) => r.linksLeftOut) };
  };
  const numbered = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `/${prefix}-${i + 1}`);

  it('lists each distinct link once, in the order of the page', async () => {
    const { links, leftOut } = await written([planned('/', ['/b', '/a', '/b', '/a#top', '/a'])]);
    expect(links).toEqual([[at('/b'), at('/a'), at('/a#top')]]);
    expect(leftOut).toEqual([undefined]);
  });

  it('lists a link once when two differ only by a credential that is masked', async () => {
    const { links } = await written([planned('/', ['/deals?token=first', '/deals?token=second'])]);
    expect(links).toEqual([[at('/deals?token=REDACTED')]]);
  });

  it("puts a page's own links before the ones that every planned page has", async () => {
    const { links } = await written([planned('/a', ['/home', '/about', '/only-a', '/both']), planned('/b', ['/home', '/only-b', '/about', '/both']), planned('/c', ['/about', '/home'])]);
    expect(links).toEqual([
      [at('/only-a'), at('/both'), at('/home'), at('/about')],
      [at('/only-b'), at('/both'), at('/home'), at('/about')],
      [at('/about'), at('/home')],
    ]);
  });

  it('keeps the order of a single page, where nothing is shared', async () => {
    expect((await written([planned('/a', ['/home', '/only-a'])])).links).toEqual([[at('/home'), at('/only-a')]]);
  });

  it('shares nothing when one planned page has no link', async () => {
    const { links } = await written([planned('/a', ['/home', '/only-a']), planned('/b', ['/home', '/only-b']), planned('/c')]);
    expect(links).toEqual([[at('/home'), at('/only-a')], [at('/home'), at('/only-b')], []]);
  });

  it('cuts the shared links first, at 100 links, and says how many distinct ones were left out', async () => {
    const nav = numbered('nav', 100);
    const { links, leftOut } = await written([planned('/a', [...nav, '/own-1', '/own-2', '/own-1']), planned('/b', nav)]);
    expect([links[0]?.length, links[0]?.slice(0, 3), links[0]?.at(-1)]).toEqual([100, [at('/own-1'), at('/own-2'), at('/nav-1')], at('/nav-98')]);
    expect(leftOut).toEqual([2, undefined]);
  });

  it('writes the count of left out links into pack.md, and no count when all are listed', async () => {
    const { runDir, routes } = await written([planned('/a', numbered('a', 103)), planned('/b', ['/one'])]);
    const pack: PlanPack = { schemaVersion: 1, runDir, configPath: '', specsDir: '', baseURL: HOST, routes, answerPath: join(runDir, 'plan', 'answer.json'), ingestCommand: 'x' };
    const lines = renderPlanPackMarkdown(pack)
      .split('\n')
      .filter((line) => line.startsWith('- Links'));
    expect(lines).toEqual(['- Links (100, same-origin only; 3 more left out):', '- Links (1, same-origin only):']);
  });
});
