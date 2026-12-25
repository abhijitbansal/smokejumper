import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareCrawl, type CrawlOptions } from '../src/commands/crawl';
import { stateCoversOrigin } from '../src/commands/crawl-auth';
import { planPerf, type ExecuteArgs } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { configYaml, tempProject } from './helpers';

// The real reader, watched: stateCoversOrigin swallows every read error and prints nothing, so a refusal that came
// after the read could not be seen in stderr. The spy makes "the state file is not read" something that can fail.
vi.mock('../src/commands/crawl-auth', async (importActual) => {
  const actual = await importActual<typeof import('../src/commands/crawl-auth')>();
  return { ...actual, stateCoversOrigin: vi.fn(actual.stateCoversOrigin) };
});

beforeEach(() => {
  vi.mocked(stateCoversOrigin).mockClear();
});

const BASE = 'http://127.0.0.1:4010';
const SECRET = 'cookie-value-that-must-never-be-printed';

interface ProjectSpec {
  /** names of the config's `auth` entries; each saves its state in `.auth/<name>.json` */
  auth?: string[];
  crawlAuth?: string;
  /** cookie domains of the state file of every auth entry; absent writes no state file */
  cookieDomains?: string[];
  /** origins of the `localStorage` part of the state file */
  storageOrigins?: string[];
  /** written as the state file instead of JSON built from the two above */
  rawState?: string;
  /** the config's `perf` section */
  perf?: object;
}

/** A project directory with a config and, per auth name, a state file. */
async function projectWith(p: ProjectSpec = {}): Promise<string> {
  const names = p.auth ?? [];
  const auth = Object.fromEntries(names.map((n) => [n, { storageState: `.auth/${n}.json` }]));
  const config = { baseURL: BASE, ...(names.length > 0 ? { auth } : {}), ...(p.crawlAuth !== undefined ? { crawl: { auth: p.crawlAuth } } : {}), ...(p.perf !== undefined ? { perf: p.perf } : {}) };
  const files: Record<string, string> = { 'smokejumper.config.yaml': configYaml(config) };
  for (const n of names) {
    if (p.rawState !== undefined) files[`.auth/${n}.json`] = p.rawState;
    else if (p.cookieDomains !== undefined || p.storageOrigins !== undefined) {
      const cookies = (p.cookieDomains ?? []).map((domain) => ({ name: 'sid', value: SECRET, domain, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }));
      const origins = (p.storageOrigins ?? []).map((origin) => ({ origin, localStorage: [{ name: 'token', value: SECRET }] }));
      files[`.auth/${n}.json`] = JSON.stringify({ cookies, origins });
    }
  }
  return tempProject(files);
}

/** Calls prepareCrawl in `cwd` with a fake io. `result` is the exit code or what `executeAndReport` would run. */
async function prepare(url: string, options: CrawlOptions, cwd: string): Promise<{ result: ExecuteArgs | number; stderr: string }> {
  const f = fakeIo(cwd);
  const result = await prepareCrawl(url, options, f.io);
  return { result, stderr: f.stderr() };
}

const planOf = (r: { result: ExecuteArgs | number }): ExecuteArgs => {
  if (typeof r.result === 'number') throw new Error(`prepareCrawl exited ${r.result}`);
  return r.result;
};

describe('perf.longRequests in a crawl', () => {
  it('reaches the plan of a crawl with no spec, apart from the thresholds', async () => {
    const r = await prepare(`${BASE}/`, {}, await projectWith({ perf: { longRequests: ['/api/poll/**'] } }));
    const plan = planPerf(planOf(r).config.perf);
    expect(plan).toMatchObject({ longRequests: ['/api/poll/**'] });
    expect(plan.thresholds).not.toHaveProperty('longRequests');
  });
});

describe('crawl --auth', () => {
  it('exits 2 and lists the accepted names for an unknown auth', async () => {
    const r = await prepare(`${BASE}/`, { auth: 'root' }, await projectWith({ auth: ['user', 'admin'] }));
    expect(r.result).toBe(2);
    expect(r.stderr).toBe('error: --auth "root": unknown auth; accepted: user, admin\n');
  });

  it('does not list a name that looks like a key and its value', async () => {
    const r = await prepare(`${BASE}/`, { auth: 'root' }, await projectWith({ auth: ['user:S3CRETVALUE', 'admin'] }));
    expect(r.result).toBe(2);
    expect(r.stderr).toBe('error: --auth "root": unknown auth; accepted: (not shown), admin (a name with a space, ":" or "=" may hold a secret)\n');
  });

  it('exits 2 and says no auth is configured when the config has none', async () => {
    const r = await prepare(`${BASE}/`, { auth: 'user' }, await projectWith());
    expect(r.result).toBe(2);
    expect(r.stderr).toBe('error: --auth "user": unknown auth; no auth is configured\n');
  });

  it('exits 2 when there is no config at all', async () => {
    const r = await prepare(`${BASE}/`, { auth: 'user' }, await tempProject());
    expect(r.result).toBe(2);
    expect(r.stderr).toBe('error: --auth "user": unknown auth; no auth is configured\n');
  });

  it('exits 2 for a URL on another origin and reads no state file', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['127.0.0.1'] });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user' }, cwd);
    expect(r.result).toBe(2);
    expect(r.stderr).toContain(
      `--auth is refused: http://127.0.0.1:9 is not the origin of baseURL (${BASE}), and a saved sign-in is only sent to its own site; pass --project if this URL is the project's own app`,
    );
    expect(r.stderr).not.toContain('user.json');
    expect(r.stderr).not.toContain('running anonymously');
    expect(stateCoversOrigin).not.toHaveBeenCalled();
  });

  it('exits 2 for an unknown auth name before any state file is read', async () => {
    const r = await prepare('http://127.0.0.1:9/', { auth: 'root', project: true }, await projectWith({ auth: ['user'], cookieDomains: ['127.0.0.1'] }));
    expect(r.result).toBe(2);
    expect(stateCoversOrigin).not.toHaveBeenCalled();
  });

  it('does read the state file for another origin with --project (control: the spy sees a read when there is one)', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['127.0.0.1'] });
    await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(stateCoversOrigin).toHaveBeenCalledTimes(1);
  });

  it('is accepted for another origin with --project, and says when the state has no cookie for it', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['app.test'] });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(typeof r.result).toBe('object');
    expect(r.stderr).toBe('crawl: the saved sign-in "user" has no cookies for http://127.0.0.1:9; pages there are requested without it\n');
    // the plan carries no sign-in, so the run does not name one in its report
    expect(planOf(r).crawl?.auth).toBeUndefined();
  });

  it('with --project and a cookie for the start host, signs in and names it', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['127.0.0.1'] });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it('puts the name in the plan for the project origin', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['127.0.0.1'] });
    const r = await prepare(`${BASE}/`, { auth: 'user' }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it('never prints a value of the state file, even when it says the cookie is missing', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['app.test'] });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(r.stderr).not.toContain(SECRET);
    expect(r.stderr).not.toContain('.auth');
  });

  it.each([
    ['a cookie for the host itself', 'app.test', 'http://app.test/', true],
    ['a host-only cookie does not reach a subdomain', 'app.test', 'http://www.app.test/', false],
    ['a domain cookie reaches a subdomain', '.app.test', 'http://www.app.test/', true],
    ['a domain cookie reaches its own host', '.app.test', 'http://app.test/', true],
    ['a domain cookie does not reach a host that only ends the same way', '.app.test', 'http://badapp.test/', false],
    ['a domain is read in any letter case', '.APP.test', 'http://www.app.test/', true],
    ['a cookie of an IPv6 host', '::1', 'http://[::1]:9/', true],
  ])('cookie domains: %s', async (_name, domain, url, matches) => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: [domain] });
    const r = await prepare(url, { auth: 'user', project: true }, cwd);
    expect(planOf(r).crawl?.auth).toBe(matches ? 'user' : undefined);
    expect(r.stderr).toContain(matches ? 'crawling signed in as "user"' : 'has no cookies for');
  });

  it('counts localStorage of the start origin as state for it, since no cookie is needed to sign in with it', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: [], storageOrigins: ['http://127.0.0.1:9'] });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it.each([
    ['does not exist yet', undefined],
    ['is not JSON', 'not json at all'],
    ['is JSON of another shape', '{"cookies": "none"}'],
  ])('skips the cookie check when the state file %s, and prints no path', async (_name, rawState) => {
    const cwd = await projectWith({ auth: ['user'], ...(rawState !== undefined ? { rawState } : {}) });
    const r = await prepare('http://127.0.0.1:9/', { auth: 'user', project: true }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it('does not check the cookies of a crawl of the baseURL origin (its state may sign in with localStorage or a setup script)', async () => {
    const cwd = await projectWith({ auth: ['user'], cookieDomains: ['app.test'] });
    const r = await prepare(`${BASE}/`, { auth: 'user' }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });
});

// `crawl.robots` (D439) for a site that is not the config's baseURL; what a crawl then requests is in robots.browser.test.ts
describe('crawl.robots in the plan of a crawl of another site', () => {
  const robotsProject = (crawl?: { robots: 'ignore' }): Promise<string> =>
    tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: BASE, ...(crawl ? { crawl } : {}) }) });
  const crawlOf = async (crawl?: { robots: 'ignore' }) => planOf(await prepare('http://127.0.0.1:9/', {}, await robotsProject(crawl))).crawl;

  it('does not obey robots.txt with crawl.robots: ignore', async () => {
    expect(await crawlOf({ robots: 'ignore' })).not.toHaveProperty('obeyRobots');
  });

  it('obeys it by default (control)', async () => {
    expect(await crawlOf()).toHaveProperty('obeyRobots', true);
  });
});

// which crawls are runs of the project folder, for the git state `buildRunReport` records (D346 (8))
describe('a crawl that is not a run of the project folder', () => {
  it('is marked anonymous for another origin than the project baseURL, and is not marked noConfig', async () => {
    const plan = planOf(await prepare('http://127.0.0.1:9/', {}, await projectWith()));
    expect(plan.anonymous).toBe(true);
    expect(plan).not.toHaveProperty('noConfig');
  });

  it('is marked noConfig when there is no config file, and is not anonymous', async () => {
    const plan = planOf(await prepare('http://127.0.0.1:9/', {}, await tempProject()));
    expect(plan.noConfig).toBe(true);
    expect(plan).not.toHaveProperty('anonymous');
  });

  it('is marked neither for a crawl of the project baseURL (control: its folder is the one that is read)', async () => {
    const plan = planOf(await prepare(`${BASE}/`, {}, await projectWith()));
    expect(plan).not.toHaveProperty('anonymous');
    expect(plan).not.toHaveProperty('noConfig');
  });

  it('is marked neither for another origin with --project', async () => {
    const plan = planOf(await prepare('http://127.0.0.1:9/', { project: true }, await projectWith()));
    expect(plan).not.toHaveProperty('anonymous');
    expect(plan).not.toHaveProperty('noConfig');
  });
});

describe('crawl.auth from the config', () => {
  it('applies to a crawl of the baseURL origin and is named', async () => {
    const r = await prepare(`${BASE}/`, {}, await projectWith({ auth: ['user'], crawlAuth: 'user' }));
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it('is replaced by --auth', async () => {
    const r = await prepare(`${BASE}/`, { auth: 'admin' }, await projectWith({ auth: ['user', 'admin'], crawlAuth: 'user' }));
    expect(planOf(r).crawl?.auth).toBe('admin');
    expect(r.stderr).toBe('crawling signed in as "admin"\n');
  });

  it('is dropped for a foreign crawl, and the anonymous notice says so', async () => {
    const r = await prepare('http://127.0.0.1:9/', {}, await projectWith({ auth: ['user'], crawlAuth: 'user' }));
    const plan = planOf(r);
    expect(plan.crawl?.auth).toBeUndefined();
    const notice = `crawl: http://127.0.0.1:9 is not this project's baseURL; running anonymously (crawl.auth "user" is not used)`;
    expect(r.stderr).toBe(`${notice}\n`);
    expect(plan.notices).toEqual([notice]);
  });

  it('keeps the plain anonymous notice when the config has no crawl.auth (control)', async () => {
    const r = await prepare('http://127.0.0.1:9/', {}, await projectWith({ auth: ['user'] }));
    const notice = `crawl: http://127.0.0.1:9 is not this project's baseURL; running anonymously`;
    expect(r.stderr).toBe(`${notice}\n`);
    expect(planOf(r).notices).toEqual([notice]);
  });

  it('applies to another origin with --project, as a spec auth does', async () => {
    const cwd = await projectWith({ auth: ['user'], crawlAuth: 'user', cookieDomains: ['127.0.0.1'] });
    const r = await prepare('http://127.0.0.1:9/', { project: true }, cwd);
    expect(planOf(r).crawl?.auth).toBe('user');
    expect(r.stderr).toBe('crawling signed in as "user"\n');
  });

  it('a crawl with no auth prints no sign-in line and carries none (control)', async () => {
    const r = await prepare(`${BASE}/`, {}, await projectWith({ auth: ['user'] }));
    expect(planOf(r).crawl?.auth).toBeUndefined();
    expect(r.stderr).toBe('');
  });
});
