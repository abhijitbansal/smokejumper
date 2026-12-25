import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

// `analyze` end to end (v0.2 P5 Task 9): a real crawl writes the request logs (P4) into a named run group (P2),
// and the built CLI reads them back. This is the seam check between the three phases.

const ITEMS = '/api/items';
const EXTRA = '/api/extra';

// The tests share one site and one `e2e` group of runs, in file order: the second needs the first run on disk
// and the third needs the second. They are one describe (tests of a describe run in order, one at a time), never to be split or shuffled.
describe('analyze reads the runs a real crawl wrote', () => {
  let server: TestServer;
  let cwd: string;
  let extra = false;
  const firstRef = { value: '' };

  beforeAll(async () => {
    cwd = await tempProject();
    const calls = (): string =>
      `fetch('${ITEMS}?id=1');fetch('${ITEMS}?id=2');${extra ? `fetch('${EXTRA}');` : ''}`;
    const json = respond.json(200, { ok: true }, { 'cache-control': 'no-cache' });
    server = await startServer({
      routes: {
        '/': respond.html(page('<a href="/a">A</a>')),
        // a handler, not a constant: `extra` is read when the page is requested
        '/a': (req, res) => respond.html(page('<p>Items</p>', `<script>${calls()}</script>`))(req, res),
        [ITEMS]: json,
        [EXTRA]: json,
      },
    });
  });
  afterAll(() => server.close());

  const runsDir = (): string => join(cwd, '.smokejumper', 'runs');
  const topRef = async (): Promise<string> => (await readFile(join(runsDir(), 'latest.txt'), 'utf8')).trim();
  const crawl = () => runCli(['crawl', `${server.url}/`, '--viewports', '1440', '--run-id', 'e2e'], { cwd });
  const readJson = async (file: string): Promise<any> => JSON.parse(await readFile(file, 'utf8'));
  const statsOf = async (ref: string) => readJson(join(runsDir(), ref, 'analysis', 'stats.json'));

  it('analyze reads the request logs a real crawl wrote', async () => {
    const crawled = await crawl();
    expect(crawled.code, crawled.stderr).toBe(0);
    firstRef.value = await topRef();

    const r = await runCli(['analyze', 'e2e', '--print'], { cwd });
    expect(r.code, r.stderr).toBe(0);

    const stats = await statsOf(firstRef.value);
    expect(stats.pages.map((p: { route: string }) => p.route).sort()).toEqual(['/', '/a']);
    const a = stats.pages.find((p: { route: string }) => p.route === '/a');
    expect(a.nearDuplicates).toEqual([{ method: 'GET', path: ITEMS, count: 2, queries: 2 }]);
    expect(a.endpoints.map((x: { endpoint: string }) => x.endpoint)).toEqual([`GET ${ITEMS}`]);
    // P4's sizes arrived: a number above 0, and every call had one
    expect(typeof a.transferBytes).toBe('number');
    expect(a.transferBytes).toBeGreaterThan(0);
    expect(a.unsizedRequests).toBe(0);
    expect(stats.compare).toBeNull();
  });

  it('the second run of a group is compared with the first, and a new endpoint is flagged', async () => {
    extra = true;
    const crawled = await crawl();
    expect(crawled.code, crawled.stderr).toBe(0);
    const secondRef = await topRef();
    expect(secondRef).not.toBe(firstRef.value);

    const r = await runCli(['analyze', 'e2e', '--print'], { cwd });
    expect(r.code, r.stderr).toBe(0);

    const stats = await statsOf(secondRef);
    expect(stats.compare).toMatchObject({ how: 'group' });
    expect(stats.compare.run.ref).toBe(firstRef.value);
    expect(stats.flags.map((x: { kind: string; endpoint: string }) => [x.kind, x.endpoint])).toEqual([['endpoint-new', `GET ${EXTRA}`]]);
    expect(r.stderr).toContain(`GET ${EXTRA} is new (the compare run did not call it)`);
  });

  it('the pack and an ingested answer end in the report, and the verdict of the run stays', async () => {
    const runDir = join(runsDir(), await topRef());
    const packed = await runCli(['analyze', 'e2e'], { cwd, env: { npm_config_user_agent: 'npm/11.0.0' } });
    expect(packed.code, packed.stderr).toBe(0);
    expect(packed.stdout).toBe(`${join(runDir, 'analysis', 'pack.md')}\n`);

    const pack = await readJson(join(runDir, 'analysis', 'pack.json'));
    expect(pack.citable).toContain('F1');
    const answer = {
      reviewer: { model: 'test-model', harness: 'test' },
      anomalies: [
        {
          route: '/a',
          viewport: 1440,
          kind: 'regression',
          severity: 'medium',
          confidence: 'high',
          title: 'A new call on /a',
          evidence: `GET ${EXTRA} is called now and was not in the earlier run.`,
          cause: 'This run makes a call the earlier one did not.',
          suggestion: 'Check that the new call is meant.',
          cites: ['F1'],
        },
      ],
    };
    await writeFile(pack.answerPath, JSON.stringify(answer));

    const before = await readJson(join(runDir, 'report.json'));
    // the command the pack prints names its two paths in single quotes; a temp folder has no quote of its own
    const paths = [...(pack.ingestCommand as string).matchAll(/'([^']*)'/g)].map((m) => m[1] as string);
    expect(pack.ingestCommand).toMatch(/^npx smokejumper analyze '/);
    expect(paths).toEqual([runDir, pack.answerPath]);

    const ingested = await runCli(['analyze', paths[0] as string, '--ingest', paths[1] as string], { cwd });
    expect(ingested.code, ingested.stderr).toBe(0);

    const html = await readFile(join(runDir, 'report.html'), 'utf8');
    expect(html).toContain('>Anomalies (advisory)</h2>');
    const after = await readJson(join(runDir, 'report.json'));
    expect(after.analysis.anomalies).toHaveLength(1);
    expect(after.summary.exitCode).toBe(before.summary.exitCode);
    expect(after.summary.exitCode).toBe(0);
  });
});
