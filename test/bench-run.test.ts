import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readScoring, type Scoring } from '../bench/config';
import { accept, brokenFreeze, crawlSite, freeze, loadRatios, packSite } from '../bench/run';
import { isRefused, tool } from '../bench/tool';
import { newFolder, put, SCORING } from './helpers/bench-scoring';

/** A stand-in for the installed tool: it writes down how it was called and leaves the run a real one would leave. */
const FAKE = `
const fs = require('node:fs'); const path = require('node:path');
const args = process.argv.slice(2); const cwd = args[args.indexOf('--cwd') + 1]; const rest = args.slice(2); const command = rest[0];
const log = path.join(cwd, 'calls.txt'); fs.appendFileSync(log, rest.join(' ') + '\\n');
const n = fs.readFileSync(log, 'utf8').split('\\n').length; const name = rest[rest.indexOf('--run-id') + 1];
const plan = JSON.parse(fs.existsSync(path.join(cwd, '../fake.json')) ? fs.readFileSync(path.join(cwd, '../fake.json'), 'utf8') : '{}');
const run = path.join(cwd, '.smokejumper/runs', name, '2027010' + n + '-000000-aaaa');
if (command === 'plan' && plan.packErr) console.error(plan.packErr);
if (command === 'run' && plan.crash) process.exit(1);
if (command === 'crawl' && plan.crashAt === n) process.exit(1);
if (command === 'crawl' && plan.err) { console.error(plan.err); process.exit(2); }
if (rest.includes('--run-id')) { fs.mkdirSync(run, { recursive: true });
  if (command === 'plan') { fs.mkdirSync(run + '/plan'); fs.writeFileSync(run + '/plan/pack.md', 'answer in ' + run); }
  else fs.writeFileSync(run + '/report.json', JSON.stringify({ findings: plan.findings || [], pages: plan.pages || [{ metrics: { loadMs: 100 } }], summary: { exitCode: 0 } })); }
if (rest[1] === 'proposals') console.log(JSON.stringify({ proposals: [{ specId: 'home', digest: 'd1', state: fs.existsSync(path.join(cwd, 'accepted')) ? 'accepted' : 'pending' }, { specId: 'about', digest: 'd2', state: plan.second || 'pending' }] }));
if (rest[1] === 'accept') fs.writeFileSync(path.join(cwd, 'accepted'), 'x');
if (command === 'review') console.log('host=' + process.env.SMOKEJUMPER_RUN_ID_HOST + ' key=' + process.env.SMOKEJUMPER_API_KEY);
`;

function scoring(fake?: object): Scoring {
  const folder = newFolder();
  put(folder, 'scoring.json', SCORING);
  for (const build of ['b987', 'b990']) put(folder, `tools/${build}/node_modules/smokejumper/dist/cli.js`, FAKE);
  if (fake !== undefined) for (const site of ['alpha', 'beta']) put(folder, `runs/${site}/fake.json`, fake);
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
  it('sends no request to a site that is judged by its crawl alone, and still answers the site agent', async () => {
    const s = scoring();
    s.sites[0]!.crawlOnly = true;
    await expect(tool(s, 'alpha', 'after', ['run', '--run-id', 'specrun'])).rejects.toThrow('alpha is judged by its crawl alone');
    expect(existsSync(join(s.folder, 'runs/alpha/b990/calls.txt'))).toBe(false);
    expect(await tool(s, 'alpha', 'after', ['review', 'x'])).toBe(0);
  });
  it('asks nothing more of an unseen site whose crawl met a link that answered 429, marked or not', async () => {
    const s = scoring({ findings: [{ message: 'Link to /old returns 429' }] });
    s.builds = { after: s.builds.after };
    s.repeats = [];
    expect(await crawlSite(s, 'alpha', 'after', waits().wait)).toEqual({ site: 'alpha', refused: false, crawls: 1 });
    const asked = calls(s, 'alpha/b990');
    await expect(packSite(s, 'alpha', 'after')).rejects.toThrow('alpha: a link answered 429 in its crawl: write "crawlOnly": true beside it in scoring.json');
    await expect(accept(s, 'alpha', 'after')).rejects.toThrow('alpha: a link answered 429 in its crawl');
    s.sites[0]!.crawlOnly = true;
    await expect(packSite(s, 'alpha', 'after')).rejects.toThrow('alpha is judged by its crawl alone');
    await expect(accept(s, 'alpha', 'after')).rejects.toThrow('alpha is judged by its crawl alone');
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('alpha is judged by its crawl alone');
    expect(calls(s, 'alpha/b990')).toEqual(asked);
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
  it('crawls nothing into a folder whose name could not be hidden later', async () => {
    const s = scoring();
    s.builds.after.folder = 'last';
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('the build folder "last" must hold a digit');
    expect(existsSync(join(s.folder, 'runs/alpha/last'))).toBe(false);
  });
  it('never crawls a build a third time', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('alpha: the build after has 2 finished crawls already');
  });
});

describe('an unseen site', () => {
  const unseen = (): Scoring => {
    const s = scoring({ pages: ['/', '/', '/gone', '/a', '/b', '/c', '/d'].map((route) => ({ route, status: route === '/gone' ? 404 : 200 })) });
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
  it('without routes of its own gets a pack for the first four pages that its crawl could open', async () => {
    const s = unseen();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    expect(calls(s, 'alpha/b990').at(-1)).toBe('plan --pack / /a /b /c --run-id specs');
  });
});

describe('a site that refused', () => {
  const refusing = { pages: [{ route: '/', status: 429 }] };
  it('gets no browser of any command, and the commands without one still work', async () => {
    const s = scoring();
    put(s.folder, 'refused/alpha', 'x');
    for (const args of [['crawl', 'https://alpha.example/'], ['run', '--run-id', 'specrun'], ['plan', '--pack', '/']]) await expect(tool(s, 'alpha', 'after', args)).rejects.toThrow('alpha refused before: it gets no further request');
    expect(existsSync(join(s.folder, 'runs/alpha/b990/calls.txt'))).toBe(false);
    expect(await tool(s, 'alpha', 'after', ['review', 'x'])).toBe(0);
  });
  it('is noted when the journeys meet the refusal, so the repeat does not run', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    put(s.folder, 'runs/alpha/fake.json', refusing);
    await expect(accept(s, 'alpha', 'after')).rejects.toThrow('alpha refused during the journeys');
    await expect(accept(s, 'alpha', 'after2')).rejects.toThrow('alpha refused before');
  });
  it('is noted when a pack meets it', async () => {
    const s = scoring({ packErr: 'warning: skipped /: status 429' });
    await expect(packSite(s, 'beta', 'after')).rejects.toThrow('beta refused');
    expect(existsSync(join(s.folder, 'refused/beta'))).toBe(true);
  });
});

describe('packSite, when something is wrong', () => {
  it('takes no pack that lacks a route', async () => {
    await expect(packSite(scoring({ packErr: 'warning: skipped /about: status 404' }), 'beta', 'after')).rejects.toThrow('beta: the pack lacks a route: warning: skipped /about: status 404');
  });
  it('sets that pack aside, so that nobody drafts from it', async () => {
    const s = scoring({ packErr: 'warning: skipped /about: status 404' });
    await expect(packSite(s, 'beta', 'after')).rejects.toThrow('lacks a route');
    await expect(accept(s, 'beta', 'after')).rejects.toThrow('there is no spec pack of beta');
    expect(existsSync(join(s.folder, 'runs/beta/b990/.smokejumper/runs/specs-refused/20270102-000000-aaaa/plan/pack.md'))).toBe(true);
  });
  it('asks the site nothing when the copies are there already', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    await packSite(s, 'alpha', 'after');
    const before = calls(s, 'alpha/b990').length;
    await expect(packSite(s, 'alpha', 'after')).rejects.toThrow('b990-repeat exists');
    expect(calls(s, 'alpha/b990')).toHaveLength(before);
  });
});

describe('browsers', () => {
  it('two commands never open one site at the same time', async () => {
    const s = scoring();
    put(s.folder, `busy/alpha.${process.ppid}`, '');
    await expect(tool(s, 'alpha', 'after', ['run'])).rejects.toThrow('alpha is busy');
    expect(existsSync(join(s.folder, 'runs/alpha/b990/calls.txt'))).toBe(false);
  });
  it('five sites at once is the most, and a mark of a process that ended does not count', async () => {
    const s = scoring();
    for (const n of [1, 2, 3, 4]) put(s.folder, `busy/s${n}.${process.ppid}`, '');
    for (const name of ['.DS_Store', 's6', 's7.0', `s1.${process.pid}`]) put(s.folder, `busy/${name}`, '');
    put(s.folder, 'busy/s5.999999999', '');
    put(s.folder, 'busy/alpha.999999999', '');
    expect(await tool(s, 'alpha', 'after', ['run'])).toBe(0);
    expect(readdirSync(join(s.folder, 'busy')).filter((name) => name.startsWith('alpha'))).toEqual([]);
    put(s.folder, `busy/s5.${process.ppid}`, '');
    await expect(tool(s, 'alpha', 'after', ['run'])).rejects.toThrow('five browsers are at work');
  });
});

describe('a site that is open', () => {
  it('is marked by the process of the build too, which goes on when this one is stopped', async () => {
    const s = scoring();
    put(s.folder, 'tools/b990/node_modules/smokejumper/dist/cli.js', `const fs = require('node:fs'); const busy = ${JSON.stringify(join(s.folder, 'busy'))}; const look = () => fs.existsSync(busy + '/alpha.' + process.pid) ? fs.writeFileSync(process.argv[3] + '/seen', process.pid + ' ' + fs.readdirSync(busy).join(' ')) : setTimeout(look, 10); look();`);
    await tool(s, 'alpha', 'after', ['run']);
    const [pid, ...marks] = readFileSync(join(s.folder, 'runs/alpha/b990/seen'), 'utf8').split(' ');
    expect(marks.sort()).toEqual([`alpha.${pid}`, `alpha.${process.pid}`].sort());
  });
});

describe('isRefused', () => {
  const link = (n: number) => ({ groupKey: `${n}`, source: 'links', message: `/p${n} returns 429`, status: 'new', gating: false, route: '/' });
  it('two links that answer 429 are no refusal, three are', () => {
    expect(isRefused('', { findings: [link(1), link(2), link(2)], pages: [] })).toBe(false);
    expect(isRefused('', { findings: [link(1), link(2), link(3)], pages: [] })).toBe(true);
  });
  it('counts a link that answers 429 in the words of 0.7 too, which lists it as not checked', () => {
    const limited = (n: number) => ({ ...link(n), message: `Link to /p${n} not checked: it answered 429 (too many requests), which says nothing of the page behind it` });
    expect(isRefused('', { findings: [limited(1), limited(2)], pages: [] })).toBe(false);
    expect(isRefused('', { findings: [limited(1), limited(2), limited(3)], pages: [] })).toBe(true);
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

describe('loadRatios, without two crawls', () => {
  it('says so, because a site that was forgotten would pass', () => {
    const s = scoring();
    put(s.folder, 'runs/alpha/b987/.smokejumper/runs/full/20270101-000000-aaaa/report.json', { findings: [], pages: [], summary: { exitCode: 0 } });
    expect(() => loadRatios(s, 'alpha')).toThrow('alpha: two crawls of each build are needed');
  });
});

describe('a slow crawl', () => {
  it('is done again together with the other one, so that the second has Lighthouse', async () => {
    const s = scoring();
    await crawlSite(s, 'alpha', 'after', waits().wait);
    rmSync(join(s.folder, 'runs/alpha/b990/.smokejumper/runs/full/20270102-000000-aaaa'), { recursive: true });
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('alpha: only the crawl with Lighthouse is left; set both aside');
    expect(calls(s, 'alpha/b990')).toHaveLength(2);
  });
  it('is not what a crash of the second crawl leaves: then only that one is done again', async () => {
    const s = scoring({ crashAt: 3 });
    await expect(crawlSite(s, 'alpha', 'after', waits().wait)).rejects.toThrow('alpha: the crawl left no report');
    expect(await crawlSite(s, 'alpha', 'after', waits().wait)).toEqual({ site: 'alpha', refused: false, crawls: 2 });
    expect(calls(s, 'alpha/b990').at(-1)).toMatch(/ --lighthouse$/);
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
  it('can be called again when the journeys crashed after the drafts were accepted', async () => {
    const s = scoring({ crash: true });
    await packSite(s, 'beta', 'after');
    await expect(accept(s, 'beta', 'after')).rejects.toThrow('beta: the journeys left no report');
    put(s.folder, 'runs/beta/fake.json', {});
    expect(await accept(s, 'beta', 'after')).toEqual([]);
    expect(calls(s, 'beta/b990').at(-1)).toBe('run --run-id specrun');
  });
  it('names a draft that cannot be accepted any more', async () => {
    const s = scoring({ second: 'stale' });
    await packSite(s, 'beta', 'after');
    expect(await accept(s, 'beta', 'after')).toEqual(['about is stale']);
  });
});

describe('tool', () => {
  it('runs the build in its own folder, keeps the output beside it and names no computer', async () => {
    const s = scoring();
    vi.stubEnv('SMOKEJUMPER_API_KEY', 'invented');
    const code = await tool(s, 'beta', 'before', ['review', 'x']);
    vi.unstubAllEnvs();
    expect(code).toBe(0);
    expect(readFileSync(join(s.folder, 'runs/beta/b987/last-review.out'), 'utf8')).toBe('host=0 key=undefined\n');
    expect(readFileSync(join(s.folder, 'runs/beta/b987/commands.log'), 'utf8')).toMatch(/^beta before exit=0 secs=\d+ at=\S+ run=- args=review x\n$/);
  });
  it('runs nothing more in a build that is frozen, because its output would break the seal', async () => {
    const s = scoring();
    put(s.folder, 'runs/beta/b990/friction.md', 'x');
    freeze(s, 'after');
    await expect(tool(s, 'beta', 'after', ['runs'])).rejects.toThrow('the build after is frozen: no command runs in it any more');
    s.builds.before!.frozen = join(s.folder, 'earlier.sha256');
    await expect(tool(s, 'beta', 'before', ['runs'])).rejects.toThrow('the build before is frozen');
    expect(brokenFreeze(s, 'after')).toEqual([]);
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
    for (const site of ['alpha', 'beta']) for (const file of ['friction.md', '.smokejumper/runs/full/20270101-000000-aaaa/report.json', '.smokejumper/runs/full/20270101-000000-aaaa/review/answer.json', '.smokejumper/runs/full/20270101-000000-aaaa/traces/t.zip', '.smokejumper/runs/full/20270101-000000-aaaa/screenshots/p.png']) put(s.folder, `runs/${site}/b990/${file}`, file);
    put(s.folder, 'runs/alpha/b987/friction.md', 'the other build');
    expect(freeze(s, 'after')).toBe(8);
    put(s.folder, 'runs/alpha/b987/friction.md', 'changed');
    put(s.folder, 'runs/alpha/b990/.smokejumper/runs/full/20270101-000000-aaaa/traces/t.zip', 'changed');
    expect(brokenFreeze(s, 'after')).toEqual([]);
    put(s.folder, 'runs/alpha/b990/friction.md', 'changed');
    put(s.folder, 'runs/alpha/b990/.smokejumper/runs/full/20270101-000000-aaaa/screenshots/p.png', 'changed');
    expect(brokenFreeze(s, 'after')).toEqual(['alpha/b990/.smokejumper/runs/full/20270101-000000-aaaa/screenshots/p.png changed', 'alpha/b990/friction.md changed']);
  });
  it('holds the repeats too', () => {
    const s = scoring();
    put(s.folder, 'runs/alpha/b990-repeat/friction.md', 'one');
    freeze(s, 'after');
    put(s.folder, 'runs/alpha/b990-repeat/friction.md', 'two');
    expect(brokenFreeze(s, 'after')).toEqual(['alpha/b990-repeat/friction.md changed']);
  });
  it('takes the seal of an earlier scoring for the build before, and refuses what changed since', () => {
    const s = scoring();
    const file = put(s.folder, 'runs/alpha/b987/friction.md', 'one');
    s.builds.before!.frozen = join(s.folder, 'earlier.sha256');
    put(s.folder, 'earlier.sha256', `${createHash('sha256').update('one').digest('hex')}  alpha/b987/friction.md\n`);
    put(s.folder, 'runs/alpha/b987/friction.md', 'two');
    expect(() => freeze(s, 'before')).toThrow('the build before is not as it was frozen: alpha/b987/friction.md changed');
    writeFileSync(file, 'one');
    expect(freeze(s, 'before')).toBe(1);
    expect(brokenFreeze(s, 'before')).toEqual([]);
  });
});
