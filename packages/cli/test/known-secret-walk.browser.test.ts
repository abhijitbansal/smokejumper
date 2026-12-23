/**
 * A known secret that the app gives back, in every place a run can hear it: an address, a console message (one that is cut inside
 * the value), a link, an element, a flow step, an expectation, a judge's words, a judge input and a warning. The walk reads the
 * whole `report.json`, every text file of the run folder and what the copy holds, and looks for the first characters of the value.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI, type RecordedRequest } from '../../ai/test/helpers/fake-openai';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';
import { heldFiles } from './share-copy-helpers';

const SECRET = 'hunter2-long-value';
/** The first characters of the value: a text that was cut inside it still holds these. */
const HEAD = SECRET.slice(0, 8);
/** A console message that is cut at 500 characters inside the value, 12 characters of it before the cut. */
const LONG = `${'x '.repeat(244)}${SECRET}`;

const HOME = `<p>Your key is ${SECRET}</p>
<a href="/missing/${SECRET}">gone</a> <a href="/logout/${SECRET}">leave</a>
<img src="/pic-${SECRET}.png"><button id="g">Go</button>
<script>fetch('/data/${SECRET}/list'); console.error('token ${SECRET} rejected'); console.error('${LONG}')</script>`;
const SECOND = `<p>Second page</p><button>Stay</button><script>history.replaceState(null, '', '/second?v=${SECRET}')</script>`;

const HOME_SPEC = `---
route: /
purpose: Home page.
flows:
  - id: step-fails
    steps:
      - Reticulate the splines
  - id: expect-fails
    steps:
      - Click Go
    expect: the confirmation is there
invariants:
  - The key is not shown
status: approved
---
`;
// the judge sees a page at the end of a spec's flows, so the second spec has one that passes
const SECOND_SPEC = '---\nroute: /second\npurpose: Second page.\nflows:\n  - id: stay\n    steps:\n      - Click Stay\ninvariants:\n  - Nothing is wrong\nstatus: approved\n---\n';

function userText(req: RecordedRequest): string {
  const m = (req.body.messages as Array<{ role: string; content: unknown }>).find((x) => x.role === 'user');
  if (typeof m?.content === 'string') return m.content;
  return ((m?.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n');
}

/** The model says the value back: in the target of a step, in an assertion and in a verdict. The second spec gets no verdict. */
function answer(req: RecordedRequest): unknown {
  const text = userText(req);
  if (text.includes('Second page.')) return `no JSON, only ${SECRET}`;
  if (text.includes('Home page.') && text.includes('The key is not shown')) {
    return { verdicts: [{ index: 0, verdict: 'fail', reason: `the page shows ${SECRET}`, evidence: `text ${SECRET}` }] };
  }
  if (text.includes('Reticulate the splines')) return { actions: [{ kind: 'click', target: { text: `${SECRET} splines` } }] };
  return { assertions: [{ kind: 'visible', target: { text: `${SECRET} confirmed` } }] };
}

let site: TestServer;
let fake: FakeOpenAI;
beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html(page(HOME)),
      '/second': respond.html(page(SECOND)),
      [`/data/${SECRET}/list`]: (_q, r) => { r.writeHead(500); r.end('no'); },
    },
  });
  fake = await startFakeOpenAI((req) => {
    const reply = answer(req);
    return { body: chatCompletion(typeof reply === 'string' ? reply : JSON.stringify(reply), { prompt_tokens: 10, completion_tokens: 10 }) };
  });
});
afterAll(async () => {
  await site.close();
  await fake.close();
});

const config = (to: { baseURL?: string; modelURL?: string } = {}): string =>
  configYaml({
    baseURL: to.baseURL ?? site.url,
    viewports: [1440],
    http: { headers: { 'x-api-key': SECRET } },
    model: { baseURL: to.modelURL ?? fake.baseURL, name: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } },
  });

/** Every file of the run folder that is text, and every text file the copy to send holds, by name. */
async function texts(runDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const binary = /\.(png|jpe?g|webp|zip)$/;
  for (const entry of await readdir(runDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || binary.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    const name = relative(runDir, file);
    const text = await readFile(file, 'utf8');
    out.set(name, text);
    if (entry.name.endsWith('.html') && entry.name !== 'report.html') {
      for (const [held, bytes] of heldFiles(text)) if (!binary.test(held)) out.set(`copy:${held}`, bytes.toString('utf8'));
    }
  }
  return out;
}

/** The paths of the JSON values that hold the value, list positions left out: `findings[].message`. */
function holders(value: unknown, at = '', found = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (value.includes(HEAD)) found.add(at);
  } else if (Array.isArray(value)) value.forEach((item) => holders(item, `${at}[]`, found));
  else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) holders(item, at === '' ? key : `${at}.${key}`, found);
  }
  return found;
}

describe('a known secret that the app gives back, in a run', () => {
  // two flows that fail wait for their locator twice: the run takes about 30 s
  it('is in no value of report.json, no text file of the run folder, the copy, --json or the summary', { timeout: 120_000 }, async () => {
    const dir = await tempProject({ 'smokejumper.config.yaml': config(), 'smokejumper/specs/home.md': HOME_SPEC, 'smokejumper/specs/second.md': SECOND_SPEC });
    const r = await runCli(['run', '--json'], { cwd: dir });
    const { report, dir: runDir } = await latestRun(dir);

    // positive control: each place the value can come from did happen
    expect(report.flows.map((f: { flowId: string; status: string }) => `${f.flowId} ${f.status}`).sort()).toEqual(['expect-fails failed', 'stay passed', 'step-fails failed']);
    expect(report.judgments.map((j: { verdict: string }) => j.verdict).sort()).toEqual(['fail', 'unsure']);
    expect(report.judgeInputs.map((i: { specId: string }) => i.specId)).toEqual(['second']);
    expect(report.run.safety.skippedPaths).toHaveLength(1);
    expect(new Set(report.findings.map((f: { source: string }) => f.source))).toEqual(new Set(['a11y', 'broken-links', 'console', 'failed-requests', 'flow']));
    const all = await texts(runDir);
    expect([...all.keys()]).toEqual(expect.arrayContaining(['report.json', 'report.html', 'summary.md', 'junit.xml', 'llm.jsonl', 'copy:report.json']));

    expect([...holders(report)]).toEqual([]);
    expect([...all].filter(([, text]) => text.includes(HEAD)).map(([name]) => name)).toEqual([]);
    expect(r.stdout.includes(HEAD)).toBe(false);
    // the whole of stderr: the live lines of the passes, and the summary
    expect(r.stderr).toContain('report: ');
    expect(r.stderr.includes(HEAD)).toBe(false);
  });
});

describe('an action that holds a known secret, in a flow that passes', () => {
  const KEY_SPEC = `---\nroute: /\npurpose: Home page.\nflows:\n  - id: key\n    steps:\n      - Click Go\n    expect: the key is shown\nstatus: approved\n---\n`;
  let keyed: FakeOpenAI;
  beforeAll(async () => {
    const reply = { assertions: [{ kind: 'visible', target: { text: SECRET } }] };
    keyed = await startFakeOpenAI(() => ({ body: chatCompletion(JSON.stringify(reply), { prompt_tokens: 10, completion_tokens: 10 }) }));
  });
  afterAll(() => keyed.close());

  /** The text of the action cache of the spec, which a project commits. */
  const cacheOf = (dir: string): Promise<string> => readFile(join(dir, '.smokejumper', 'cache', 'home.json'), 'utf8');

  it('is not written to the action cache, and one warning says so', { timeout: 60_000 }, async () => {
    const dir = await tempProject({ 'smokejumper.config.yaml': config({ modelURL: keyed.baseURL }), 'smokejumper/specs/home.md': KEY_SPEC });

    await runCli(['run', '--no-judge'], { cwd: dir });
    const { report } = await latestRun(dir);
    const cache = await cacheOf(dir);

    // controls: the flow passed with the model's assertion, and the step that holds no secret is in the cache
    expect(report.flows.map((f: { status: string }) => f.status)).toEqual(['passed']);
    expect(cache).toContain('"stepText": "Click Go"');
    expect(cache).not.toContain(HEAD);
    expect(report.warnings.filter((w: string) => w.includes('action cache'))).toEqual([
      'an action of a flow holds a known secret, so it is not in the action cache: the next run resolves it again',
    ]);
  });
});

describe('a known secret in the route a crawl found', () => {
  const ROUTE = `/data/${SECRET}/list`;
  let crawled: TestServer;
  beforeAll(async () => {
    crawled = await startServer({
      routes: {
        '/': respond.html(page(`<a href="${ROUTE}">list</a>`)),
        [ROUTE]: respond.html(page(`<p>${SECRET}</p><script>console.error('token ${SECRET} rejected')</script>`)),
      },
    });
  });
  afterAll(() => crawled.close());

  it('stays in the route and in the names of the files made from it, and nowhere else', { timeout: 60_000 }, async () => {
    const dir = await tempProject({ 'smokejumper.config.yaml': config({ baseURL: crawled.url }) });
    const r = await runCli(['crawl', crawled.url, '--max-pages', '3'], { cwd: dir });
    const { report } = await latestRun(dir);

    // the route stays in the report, and is masked in the live line of its pass, as in the run log
    expect(r.stderr).toContain('/data/REDACTED/list@1440');
    expect(r.stderr.includes(HEAD)).toBe(false);
    expect(report.findings.map((f: { message: string }) => f.message)).toContain('console.error: token REDACTED rejected');
    expect([...holders(report)].sort()).toEqual([
      'findings[].evidence.requestLog',
      'findings[].evidence.screenshot',
      'findings[].evidence.trace',
      'findings[].route',
      'pages[].requestLog',
      'pages[].route',
      'pages[].screenshot',
      'pages[].screenshotFull',
      // the slices of the full page are named from the route too (D442)
      'pages[].screenshotParts[]',
      'pages[].snapshot',
      'pages[].trace',
    ]);
  });
});
