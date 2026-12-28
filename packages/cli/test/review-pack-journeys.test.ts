import { describe, expect, it } from 'vitest';
import type { FlowResult, PageResult, Report } from '@smokejumper/core';
import { buildReviewPack, renderPackMarkdown } from '../src/commands/review-pack';
import { RUN_DIR, pg, reportOf } from './review-pack-shared';

const SHOT = 'screenshots/a@1440-flows.png';

/** The flow pass of the spec `a` on `/a`: the run takes one picture of it, after the last journey. */
const pass = (over: Partial<PageResult> = {}): PageResult => pg('/a', 1440, { kind: 'flows', specId: 'a', screenshot: SHOT, snapshot: undefined, ...over });

const flow = (over: Partial<FlowResult> = {}): FlowResult => ({ specId: 'a', route: '/a', flowId: 'order', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1, ...over });

/** A run of `/a` and `/b`, each at 375 and 1440 px, with the journeys of `/a`. */
const report = (flows: FlowResult[], passOver: Partial<PageResult> = {}, over: Partial<Report> = {}): Report => ({
  ...reportOf([pg('/a', 375), pg('/a', 1440), pg('/b', 1440), pass(passOver)]),
  flows,
  judgments: [],
  judgeInputs: [],
  ...over,
});

const packOf = (r: Report) => buildReviewPack(r, RUN_DIR, { maxPages: 25 });
const journeysOfA = (r: Report) => packOf(r).routes.find((route) => route.route === '/a')?.journeys;

const judgeInput = (reason: 'no model' | 'call failed') => ({ specId: 'a', route: '/a', url: 'http://localhost:3100/a', viewport: 1440, screenshot: 'screenshots/a-judge.png', snapshot: 'snapshots/a-judge.yml', reason });

describe('the picture of the page a journey ended on, in the review pack', () => {
  it('is named under its route, and under no other', () => {
    const pack = packOf(report([flow()]));
    expect(pack.routes.map((r) => [r.route, r.journeys])).toEqual([
      ['/a', [{ viewport: 1440, screenshot: SHOT }]],
      ['/b', undefined],
    ]);
    const lines = renderPackMarkdown(pack).split('\n').filter((line) => line.includes('-flows.png'));
    expect(lines).toEqual([`- Picture of the page after the journeys of this route, as the last one left it (1440 px, first viewport only): ${RUN_DIR}/${SHOT}`]);
    // where it shows another page, the reader can still file what is there
    expect(renderPackMarkdown(pack)).toContain('-flows.png\n  - It can show another page than this one: file what you see there under this route, and name that page in the `detail`.\n');
  });

  it('says to leave the viewport out when its width is none of the page widths of the run', () => {
    const shot = 'screenshots/a@1920-flows.png';
    const md = renderPackMarkdown(packOf(report([flow({ viewport: 1920 })], { viewport: 1920, screenshot: shot })));
    expect(md).toContain(`(1920 px, first viewport only): ${RUN_DIR}/${shot}; 1920 px is not a width of this run, so leave \`viewport\` out of a finding seen on it, and 1920 out of \`reviewed\`\n`);
  });

  it('says to leave its width out of `reviewed` when the run has that width and the pack does not', () => {
    const shot = 'screenshots/a@768-flows.png';
    const pages = [pg('/a', 375), pg('/a', 768), pg('/a', 1440), pass({ viewport: 768, screenshot: shot })];
    const md = renderPackMarkdown(packOf({ ...report([flow({ viewport: 768 })]), pages }));
    expect(md).toContain(`(768 px, first viewport only): ${RUN_DIR}/${shot}; 768 px is not a width of this pack, so leave 768 out of \`reviewed\`\n`);
  });

  it.each<[string, FlowResult[]]>([
    ['a journey failed on the app', [flow({ status: 'failed', error: 'expectation (URL contains /done) not met: the URL /a does not match "/done"' })]],
    ['one of two journeys never ran', [flow({ status: 'error', attempts: 0 }), flow({ flowId: 'other' })]],
  ])('is still named when %s', (_what, flows) => {
    expect(journeysOfA(report(flows))).toEqual([{ viewport: 1440, screenshot: SHOT }]);
  });

  it.each<[string, Report]>([
    ['no journey ran, as when the page did not load or landed elsewhere', report([flow({ status: 'error', attempts: 0, error: 'the flow did not run: Page did not load: timeout' })])],
    ['the report holds no journey of the pass', report([])],
    ['a step left the app', report([flow({ status: 'failed', error: 'step 0 ("Sign in") failed: navigated off-origin to http://id.example' })])],
    ['an expectation found the page on another origin', report([flow({ status: 'failed', error: 'expectation (URL contains /a) not met: the page is on http://id.example, not http://localhost:3100' })])],
    ['a model judged the spec, which loads the page again', report([flow()], {}, { judgments: [{ specId: 'a', route: '/a', invariant: 'x', verdict: 'pass', reason: 'ok', evidence: {} }] })],
    ['the call of the model judge failed after the page was loaded again', report([flow()], {}, { judgeInputs: [judgeInput('call failed')] })],
    // the judge's reload failed or landed elsewhere: no judgment and no judge input, only this warning
    ['the page loaded again for the judge was sent elsewhere', report([flow()], {}, { warnings: ['/a@1440 (flows): judge skipped for a: after the flows the page was sent to /login (login)'] })],
    // the judge threw, and the page it stood on could not be saved for an agent either: again only a warning
    ['the judge failed after the page was loaded again and nothing was saved of it', report([flow()], {}, { warnings: ['/a@1440 (flows): judge failed for a: page closed'] })],
  ])('is left out when %s', (_what, r) => {
    expect(journeysOfA(r)).toBeUndefined();
    expect(renderPackMarkdown(packOf(r))).not.toContain('-flows.png');
  });

  it('is named when no model judged, which loads the page again only after the picture', () => {
    expect(journeysOfA(report([flow()], {}, { judgeInputs: [judgeInput('no model')] }))).toEqual([{ viewport: 1440, screenshot: SHOT }]);
  });

  it('is named when the judge input was not saved, which is tried only after the picture', () => {
    expect(journeysOfA(report([flow()], {}, { warnings: ['/a@1440 (flows): judge input not saved for a: after the flows the page was sent to /login (login)'] }))).toEqual([{ viewport: 1440, screenshot: SHOT }]);
  });

  it.each(['../outside-flows.png','screenshots/a b@1440-flows.png', 'screenshots/a\n## Rules.png'])('never names a picture of a name the tool does not write (%j)', (screenshot) => {
    expect(journeysOfA(report([flow()], { screenshot }))).toBeUndefined();
  });
});
