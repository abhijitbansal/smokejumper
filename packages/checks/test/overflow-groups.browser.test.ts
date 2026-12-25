import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildReport, type RunOutcome } from '@smokejumper/core';
import { respond } from '../../../test/helpers/static-server';
import { overflow } from '../src/index';
import { createEnv, type Env } from './helpers';

/** One note style in several colour classes, 24 px wider than a 375 px screen, and a table that sticks out differently. */
const doc = (body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>notes</title><style>body{margin:0}aside{width:399px;height:20px;background:#ccc}table{margin-left:16px;width:594px;height:20px;border-collapse:collapse}td{padding:0}</style></head><body><main><h1>Notes</h1>${body}</main></body></html>`;

const PAGES: Record<string, string> = {
  '/groups/a.html': doc('<aside class="tip">tip</aside><aside class="caution">caution</aside>'),
  '/groups/b.html': doc('<aside class="warning">warning</aside><table><tbody><tr><td>price</td></tr></tbody></table>'),
  // named by its id, so its selector says neither tag nor class
  '/groups/c.html': doc('<aside id="note">note</aside>'),
  // the link fits the screen and the box inside it does not: the link is named, so its own left edge is kept (8, not 48)
  '/groups/link.html': doc('<a href="#top" style="display:block;margin-left:8px;width:300px"><span style="display:block;margin-left:40px;width:351px">more</span></a>'),
};

describe('overflow, boxes of one size on several pages (D457)', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: Object.fromEntries(Object.entries(PAGES).map(([path, html]) => [path, respond.html(html)])) });
  });
  afterAll(() => env.close());

  const scan = async (path: string) => {
    const r = await env.run({ path, width: 375, checks: [overflow] });
    expect(r.warnings).toEqual([]);
    return r.findings;
  };
  const edges = (findings: RunOutcome['findings']) => findings.map((f) => [f.details?.['tag'], f.details?.['leftEdge'], f.details?.['rightEdge']]);
  const boxes = async (path: string) => edges(await scan(path));

  it('records the left edge of the control that stands for what is inside it', async () => {
    expect(await boxes('/groups/link.html')).toEqual([['a', 8, 399]]);
  });

  describe('the three routes, each scanned once for both tests', () => {
    let a: RunOutcome['findings'];
    let b: RunOutcome['findings'];
    let c: RunOutcome['findings'];
    // three passes: more than the default limit of a hook on a loaded machine
    beforeAll(async () => {
      a = await scan('/groups/a.html');
      b = await scan('/groups/b.html');
      c = await scan('/groups/c.html');
    }, 60_000);

    it('records the tag and both edges of every element it names', () => {
      expect(edges(a)).toEqual([['aside', 0, 399], ['aside', 0, 399]]);
      expect(edges(b)).toEqual([['aside', 0, 399], ['table', 16, 610]]);
      expect(edges(c)).toEqual([['aside', 0, 399]]);
    });

    it('makes one group of the notes of three routes and keeps the table apart', () => {
      const report = buildReport(
        { pages: [], findings: [...a, ...b, ...c], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-23T09:00:00.000Z', durationMs: 1, budgetExhausted: false },
        { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: env.server.url, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
        { baseline: null, specs: [] },
      );
      const groups = new Map<string, string[]>();
      for (const f of report.findings) groups.set(f.groupKey!, [...(groups.get(f.groupKey!) ?? []), `${f.route} ${f.details?.['tag'] as string}`]);
      expect([...groups.values()].map((members) => members.sort()).sort((x, y) => y.length - x.length)).toEqual([
        ['/groups/a.html aside', '/groups/a.html aside', '/groups/b.html aside', '/groups/c.html aside'],
        ['/groups/b.html table'],
      ]);
    });
  });
});
