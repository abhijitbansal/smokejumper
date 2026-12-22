// What the tests of `report --live` share: a project with one run folder, the server started on it, and a raw HTTP client.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import type { Finding, Report } from '@smokejumper/core';
import { liveServerFor } from '../src/live/command';
import type { LiveServer } from '../src/live/server';
import { finding, report } from '../../report/test/helpers';
import { memberOn } from '../../report/test/members-shared';
import { configYaml, tempProject } from './helpers';

export const RUN_ID = '20261203-120000-abcd';
export const ID_PAGE = 'ccccccccccc3';
export const ID_SECRET = 'ddddddddddd4';

/** Two pages with one failed request, a page that did not load and a secret in an address. */
export const liveFindings = (): Finding[] => [
  memberOn('a'),
  memberOn('b'),
  finding({ id: ID_PAGE, fingerprint: ID_PAGE.padEnd(64, '0'), groupKey: 'f'.repeat(64), source: 'page', route: '/gone', message: 'The page did not load', details: { kind: 'unreachable' } }),
  finding({ id: ID_SECRET, fingerprint: ID_SECRET.padEnd(64, '0'), groupKey: '9'.repeat(64), source: 'security', gating: false, route: '/a', message: 'A secret is in an address', details: { ruleId: 'secret-in-url' } }),
];

export const liveReport = (over: Partial<Report['run']> = {}): Report => {
  const base = report(liveFindings());
  return { ...base, run: { ...base.run, id: RUN_ID, ...over } };
};

/** The files of a run folder that the page links to, and some it must never serve. */
export const RUN_FILES: Record<string, string> = {
  'screenshots/a@375.png': 'PNG-BYTES-A',
  'requests/a.json': '[{"url":"http://localhost:3100/api/a"}]',
  'lighthouse/a.json': '{"audits":{}}',
  'lighthouse/a.html': '<script>fetch("../api/ignores")</script>',
  'snapshots/home-judge.yml': '- heading "Home"',
  'drafts/home.md': '# draft',
  'analysis/stats.json': '{"flags":[]}',
  'traces/a.zip': 'PK-TRACE',
  'screenshots/shot.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
  'llm.jsonl': '{"prompt":"x"}',
};

export interface LiveRun {
  root: string;
  runDir: string;
  ignoreFile: string;
  report: Report;
}

export async function liveRun(value: Report = liveReport(), files: Record<string, string | Buffer> = {}): Promise<LiveRun> {
  const run = `.smokejumper/runs/${value.run.id}`;
  const text = { ...RUN_FILES, 'report.html': '<html>disk</html>', 'report.json': JSON.stringify(value) };
  const inRun = Object.fromEntries(Object.entries(text).map(([rel, content]) => [`${run}/${rel}`, content]));
  const root = await tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3100' }), '.smokejumper/runs/latest.txt': `${value.run.id}\n`, ...inRun });
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, run, rel)), { recursive: true });
    await writeFile(join(root, run, rel), content);
  }
  return { root, runDir: join(root, run), ignoreFile: join(root, 'smokejumper', 'ignore.json'), report: value };
}

export const startLive = (run: LiveRun): Promise<LiveServer> => liveServerFor({ root: run.root, runDir: run.runDir, report: run.report, runRef: run.report.run.id, extras: {} });

/** The ignore file as it is on disk; null when there is none. */
export async function ignoreText(run: LiveRun): Promise<string | null> {
  return readFile(run.ignoreFile, 'utf8').catch(() => null);
}

export async function writeIgnore(run: LiveRun, text: string): Promise<void> {
  await mkdir(join(run.root, 'smokejumper'), { recursive: true });
  await writeFile(run.ignoreFile, text);
}

export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface Ask {
  method?: string;
  /** sent as it is: a URL class would collapse `..` before the server sees it */
  path: string;
  headers?: Record<string, string | undefined>;
  body?: string;
}

/** One request as the bytes say it, so a test can send a `Host`, an `Origin` or a path that no browser API lets through. */
export function send(server: LiveServer, ask: Ask): Promise<Answer> {
  const headers = Object.fromEntries(Object.entries({ host: `127.0.0.1:${server.port}`, ...ask.headers }).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: server.port, method: ask.method ?? 'GET', path: ask.path, headers, agent: false, setHost: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    sent.on('error', reject);
    if (ask.body !== undefined) sent.write(ask.body);
    sent.end();
  });
}

/** The token as a browser finds it: in the data block of the page. */
export async function tokenOf(server: LiveServer): Promise<string> {
  const page = await send(server, { path: `/${server.key}/` });
  const block = /<script type="application\/json" id="sj-live">(.*?)<\/script>/.exec(page.body);
  if (block === null) throw new Error('the page holds no token block');
  return (JSON.parse(block[1] as string) as { token: string }).token;
}

export const SAVE_A = { action: 'save', reason: 'vendor script', ignore: [{ id: 'aaaaaaaaaaa1', everywhere: false }] };

/** A write as the live page sends it: every condition met. A test breaks exactly one of them. */
export function writeAsk(server: LiveServer, token: string, body: unknown = SAVE_A): Ask & { headers: Record<string, string | undefined> } {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    method: 'POST',
    path: `/${server.key}/api/ignores`,
    headers: { origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json', 'x-smokejumper-token': token, 'sec-fetch-site': 'same-origin', 'content-length': String(Buffer.byteLength(text)) },
    body: text,
  };
}
