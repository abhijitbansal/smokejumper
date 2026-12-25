// A text a run saves (a request log, the text of a page, the input of a judge) goes through the scrubber that the caller hands the run
// (`scrub`: the CLI's secret values; the test's own stands in for it and also takes out a path), which `core` cannot build. Only what is
// written changes: the findings do not.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runFlowPass, runPagePass, type RawFinding } from '../src/index';
import { links, stubCheck } from './page-pass-harness';

const KNOWN = 'KNOWN-VALUE-7f3a91';
const HOME = '/Users/alice';
const PAGE = `<!doctype html><html lang="en"><title>t</title><body><main><h1>Hello</h1>
<a id="a" href="/@fs${HOME}/project/a.ts?ref=${KNOWN}">source</a>
<script>fetch('/api/${KNOWN}/items'); fetch('/@fs${HOME}/project/b.ts');</script></main></body></html>`;

/** What the CLI builds from the secret values: here the two values of this file (the CLI does not replace a home folder). */
const scrub = (text: string): string => text.replaceAll(KNOWN, 'REDACTED').replaceAll(HOME, '~');

const problem: RawFinding = { checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 'clip:#a', selector: '#a' };

describe('a text the run saves', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: { '/page': respond.html(PAGE), [`/api/${KNOWN}/items`]: respond.json(200, {}), [`/@fs${HOME}/project/b.ts`]: respond.json(200, {}) } });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const pagePass = async (over: { scrub?: (text: string) => string } = {}) => {
    const runDir = await makeTempDir('sj-scrub-');
    const result = await runPagePass({
      browser, route: '/page', url: `${server.url}/page`, width: 375, devServer: false, links, excludes: [], runDir, key: 'page@375',
      checks: [stubCheck({ findings: [problem] })], onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 50 }, ...over,
    });
    return { result, runDir };
  };

  it('takes the known values and the home folder out of the request log and the page text of a page pass', async () => {
    const { result, runDir } = await pagePass({ scrub });

    const log = readFileSync(join(runDir, 'requests/page@375.json'), 'utf8');
    const text = readFileSync(join(runDir, 'snapshots/page@375.yml'), 'utf8');
    expect(log).toContain('/api/REDACTED/items');
    expect(log).toContain('/@fs~/project/b.ts');
    expect(text).toContain('~/project/a.ts');
    for (const [name, content] of [['request log', log], ['page text', text]] as const) {
      expect(content, name).not.toContain(KNOWN);
      expect(content, name).not.toContain(HOME);
    }
    expect(result.page.requestLog).toBe('requests/page@375.json');
    expect(JSON.parse(log)).toBeInstanceOf(Array); // control: still the log of the run, as JSON
  });

  it('writes the log as it is when no scrubber is handed, which is how it was', async () => {
    const { runDir } = await pagePass();

    const log = readFileSync(join(runDir, 'requests/page@375.json'), 'utf8');
    expect(log).toContain(`/api/${KNOWN}/items`); // control: the values are in the page that the run opened
    expect(log).toContain(`/@fs${HOME}/project/b.ts`);
  });

  it('does not change a finding, its evidence or what a check read, only the files', async () => {
    const plain = await pagePass();
    const scrubbed = await pagePass({ scrub });

    // the finding names an element of the page, so its evidence holds a picture of it, and that is compared too
    expect(plain.result.findings.map((f) => f.evidence.pictures?.length)).toEqual([1]);
    expect(JSON.stringify(scrubbed.result.findings)).toBe(JSON.stringify(plain.result.findings));
    expect(scrubbed.result.page.status).toBe(plain.result.page.status);
    expect(scrubbed.result.page.requestLog).toBe(plain.result.page.requestLog);
    expect(scrubbed.result.warnings).toEqual(plain.result.warnings);
  });

  const flowPass = async (over: { scrub?: (text: string) => string } = {}) => {
    const spec = parseSpec('---\nroute: /page\npurpose: p\nflows:\n  - id: f\n    steps: [Look]\ninvariants: [It reads well]\nstatus: approved\n---\n', '/r/specs/page.md', '/r').spec;
    const runDir = await makeTempDir('sj-scrub-flow-');
    const result = await runFlowPass({
      browser, spec, baseURL: server.url, width: 375, checks: [], devServer: false, links, excludes: [], runDir, key: 'page@375-flows',
      onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 0 }, captureJudgeInputs: true,
      flows: { run: async () => ({ specId: 'page', route: '/page', flowId: 'f', viewport: 375, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 }) },
      ...over,
    });
    return { result, runDir };
  };

  it('takes them out of the request log of a flow pass and the page text kept for the judge', async () => {
    const { result, runDir } = await flowPass({ scrub });

    const log = readFileSync(join(runDir, 'requests/page@375-flows.json'), 'utf8');
    expect(log).toContain('/api/REDACTED/items');
    expect(log).not.toContain(KNOWN);
    expect(log).not.toContain(HOME);
    const input = result.judgeInputs[0];
    expect(input, 'control: a judge input was saved').toBeDefined();
    const text = readFileSync(join(runDir, input!.snapshot), 'utf8');
    expect(text).toContain('~/project/a.ts');
    expect(text).not.toContain(KNOWN);
    expect(text).not.toContain(HOME);
  });
});
