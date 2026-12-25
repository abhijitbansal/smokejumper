import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScoring, type Scoring } from '../bench/config';
import { accept, brokenFreeze, crawlSite, freeze, isRefused, loadRatios, packSite, tool } from '../bench/run';
import { newFolder, put, SCORING } from './helpers/bench-scoring';

/** A stand-in for the installed tool: it writes down how it was called and leaves the run a real one would leave. */
const FAKE = `
const fs = require('node:fs'); const path = require('node:path');
const args = process.argv.slice(2); const cwd = args[args.indexOf('--cwd') + 1]; const rest = args.slice(2); const command = rest[0];
const log = path.join(cwd, 'calls.txt'); fs.appendFileSync(log, rest.join(' ') + '\\n');
const n = fs.readFileSync(log, 'utf8').split('\\n').length; const name = rest[rest.indexOf('--run-id') + 1];
const plan = JSON.parse(fs.existsSync(path.join(cwd, '../fake.json')) ? fs.readFileSync(path.join(cwd, '../fake.json'), 'utf8') : '{}');
const run = path.join(cwd, '.smokejumper/runs', name, '2027010' + n + '-000000-aaaa');
if (command === 'crawl' && plan.err) { console.error(plan.err); process.exit(2); }
if (rest.includes('--run-id')) { fs.mkdirSync(run, { recursive: true });
  if (command === 'plan') { fs.mkdirSync(run + '/plan'); fs.writeFileSync(run + '/plan/pack.md', 'answer in ' + run); }
  else fs.writeFileSync(run + '/report.json', JSON.stringify({ findings: [], pages: plan.pages || [{ metrics: { loadMs: 100 } }], summary: { exitCode: 0 } })); }
if (rest[1] === 'proposals') console.log(JSON.stringify({ proposals: [{ specId: 'home', digest: 'd1' }, { specId: 'about', digest: 'd2' }] }));
if (command === 'review') console.log('host=' + process.env.SMOKEJUMPER_RUN_ID_HOST);
`;

function scoring(fake?: object): Scoring {
  const folder = newFolder();
  put(folder, 'scoring.json', SCORING);
  for (const build of ['b987', 'b990']) put(folder, `tools/${build}/node_modules/smokejumper/dist/cli.js`, FAKE);
  if (fake !== undefined) put(folder, 'runs/alpha/fake.json', fake);
  return readScoring(folder);
}
const calls = (s: Scoring, at: string): string[] => readFileSync(join(s.folder, 'runs', at, 'calls.txt'), 'utf8').trim().split('\n');
const waits = () => {
  const list: number[] = [];
  return { list, wait: async (ms: number): Promise<void> => void list.push(ms) };
};

describe('crawlSite', () => {
  it('crawls twice, a minute apart, the second time with Lighthouse, with the same config for every build', async () => {
    const s = scoring();
    const { list, wait } = waits();
    expect(await crawlSite(s, 'alpha', 'after', wait)).toEqual({ site: 'alpha', refused: false, crawls: 2 });
    expect(calls(s, 'alpha/b990')).toEqual(['crawl https://alpha.example/ --run-id full', 'crawl https://alpha.example/ --run-id full --lighthouse']);
    expect(list).toEqual([60_000]);
    expect(readFileSync(join(s.folder, 'runs/alpha/b990/smokejumper.config.yaml'), 'utf8')).toBe('baseURL: https://alpha.example\nconcurrency: 2\nrunIdHost: false\ncrawl:\n  maxPages: 12\nbudget:\n  maxMinutes: 20\n');
  });
  it('writes the paths a site keeps out into the config', async () => {
    const s = scoring();
    s.sites[0]!.exclude = ['/api/**'];
    await crawlSite(s, 'alpha', 'after', waits().wait);
    expect(readFileSync(join(s.folder, 'runs/alpha/b990/smokejumper.config.yaml'), 'utf8')).toContain("  exclude:\n    - '/api/**'\n");
  });
  it.each([
    ['the start address refuses', { err: 'cannot crawl https://alpha.example/: status 429' }, 0],
    ['a page refuses', { pages: [{ status: 403 }] }, 1],
  ])('asks nothing more of a site when %s', async (_, fake, crawls) => {
    const s = scoring(fake);
    const { list, wait } = waits();
    expect(await crawlSite(s, 'alpha', 'after', wait)).toEqual({ site: 'alpha', refused: true, crawls });
    expect(calls(s, 'alpha/b990')).toHaveLength(1);
    expect(list).toEqual([]);
    await expect(crawlSite(s, 'alpha', 'after', wait)).rejects.toThrow('alpha refused before');
    expect(calls(s, 'alpha/b990')).toHaveLength(1);
  });
  it('never crawls a build a third time', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('alpha: the build after has 2 finished crawls already');
  });
});

describe('an unseen site', () => {
  const unseen = (): Scoring => {
    const s = scoring({ pages: ['/', '/', '/a', '/b', '/c', '/d'].map((route) => ({ route })) });
    delete s.builds.before;
    s.sites[0]!.routes = [];
    s.repeats = [];
    return s;
  };
  it('is crawled once and obeys robots.txt', async () => {
    const s = unseen();
    expect(await crawlSite(s, 'alpha', 'after', waits().wait)).toEqual({ site: 'alpha', refused: false, crawls: 1 });
    expect(calls(s, 'alpha/b990')).toEqual(['crawl https://alpha.example/ --run-id full']);
    expect(readFileSync(join(s.folder, 'runs/alpha/b990/smokejumper.config.yaml'), 'utf8')).toContain('  maxPages: 12\n  robots: respect\n');
  });
  it('without routes of its own gets a pack for the first four routes of its crawl', async () => {
    const s = unseen();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    expect(calls(s, 'alpha/b990').at(-1)).toBe('plan --pack / /a /b /c --run-id specs');
  });
});

describe('isRefused', () => {
  const link = (n: number) => ({ groupKey: `${n}`, source: 'links', message: `/p${n} returns 429`, status: 'new', gating: false, route: '/' });
  it('two links that answer 429 are no refusal, three are', () => {
    expect(isRefused('', { findings: [link(1), link(2), link(2)], pages: [] })).toBe(false);
    expect(isRefused('', { findings: [link(1), link(2), link(3)], pages: [] })).toBe(true);
  });
  it('a page that answers 404 is no refusal', () => expect(isRefused('status 404', { findings: [], pages: [{ status: 404 }] })).toBe(false));
});

describe('loadRatios', () => {
  it('holds the median page load of each crawl against that of both crawls of the build before', () => {
    const s = scoring();
    const run = (build: string, id: string, loads: number[]) => put(s.folder, `runs/alpha/${build}/.smokejumper/runs/full/${id}/report.json`, { findings: [], pages: loads.map((loadMs) => ({ metrics: { loadMs } })), summary: { exitCode: 0 } });
    run('b987', '20270101-000000-aaaa', [100, 100, 400]);
    run('b987', '20270102-000000-aaaa', [100, 100, 100]);
    run('b990', '20270201-000000-aaaa', [125, 125, 900]);
    run('b990', '20270202-000000-aaaa', [126, 126, 126]);
    expect(loadRatios(s, 'alpha')).toEqual([{ run: '20270201-000000-aaaa', ratio: 1.25, counts: true }, { run: '20270202-000000-aaaa', ratio: 1.26, counts: false }]);
  });
});

describe('packSite', () => {
  it('makes the pack for the routes of the site and gives a repeat site its own copy, with its own paths', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    expect(calls(s, 'alpha/b990').at(-1)).toBe('plan --pack / /about --run-id specs');
    const at = join(s.folder, 'runs/alpha/b990-repeat');
    expect(readFileSync(join(at, '.smokejumper/runs/specs/20270104-000000-aaaa/plan/pack.md'), 'utf8')).toBe(`answer in ${at}/.smokejumper/runs/specs/20270104-000000-aaaa`);
    expect(existsSync(join(at, 'smokejumper.config.yaml'))).toBe(true);
    // the crawl that is reviewed is the second one, so only that is copied
    expect(existsSync(join(at, '.smokejumper/runs/full/20270103-000000-aaaa/report.json'))).toBe(true);
    expect(existsSync(join(at, '.smokejumper/runs/full/20270102-000000-aaaa'))).toBe(false);
  });
});

describe('accept', () => {
  it('accepts every draft as written by its digest, then runs the journeys once', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    await accept(s, 'alpha', 'after');
    const pack = join(s.folder, 'runs/alpha/b990/.smokejumper/runs/specs/20270104-000000-aaaa');
    expect(calls(s, 'alpha/b990').slice(3)).toEqual([`spec proposals ${pack} --json`, `spec accept ${pack} home --proposal d1`, `spec accept ${pack} about --proposal d2`, 'run --run-id specrun']);
    await expect(accept(s, 'alpha', 'after')).rejects.toThrow('alpha: the journeys of the build after have run already');
  });
});

describe('tool', () => {
  it('runs the build in its own folder, keeps the output beside it and names no computer', async () => {
    const s = scoring();
    const code = await tool(s, 'beta', 'before', ['review', 'x']);
    expect(code).toBe(0);
    expect(readFileSync(join(s.folder, 'runs/beta/b987/last-review.out'), 'utf8')).toBe('host=0\n');
    expect(readFileSync(join(s.folder, 'runs/beta/b987/commands.log'), 'utf8')).toMatch(/^beta before exit=0 secs=\d+ at=\S+ args=review x\n$/);
  });
  it('names a build that is not installed', async () => {
    const s = scoring();
    delete s.builds.after.tool;
    await expect(tool(s, 'beta', 'after', ['runs'])).rejects.toThrow('builds.after.tool is needed to run the build');
  });
});

describe('freeze', () => {
  it('holds the answers of the agents and the reports, and notices a change', async () => {
    const s = scoring();
    for (const site of ['alpha', 'beta']) for (const file of ['friction.md', '.smokejumper/runs/full/20270101-000000-aaaa/report.json', '.smokejumper/runs/full/20270101-000000-aaaa/review/answer.json', '.smokejumper/runs/full/20270101-000000-aaaa/trace.bin']) put(s.folder, `runs/${site}/b990/${file}`, file);
    put(s.folder, 'runs/alpha/b987/friction.md', 'the other build');
    expect(freeze(s, 'after')).toBe(6);
    put(s.folder, 'runs/alpha/b987/friction.md', 'changed');
    put(s.folder, 'runs/alpha/b990/.smokejumper/runs/full/20270101-000000-aaaa/trace.bin', 'changed');
    expect(brokenFreeze(s, 'after')).toEqual([]);
    put(s.folder, 'runs/alpha/b990/friction.md', 'changed');
    expect(brokenFreeze(s, 'after')).toEqual(['alpha/b990/friction.md changed']);
  });
});
