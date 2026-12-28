import { describe, expect, it } from 'vitest';
import { findingId, fingerprint, type Finding, type FlowResult, type PageResult, type Report } from '@smokejumper/core';
import { renderJunit } from '../src/junit';
import { finding, report } from './helpers';
import { findAll, parseXml, type XmlElement } from './xml';

function page(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 1000, metrics: {}, ...over };
}

function flow(over: Partial<FlowResult> = {}): FlowResult {
  return {
    specId: 'checkout',
    route: '/checkout',
    flowId: 'place-order',
    viewport: 1440,
    status: 'passed',
    attempts: 1,
    steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }],
    modelCalls: 0,
    durationMs: 2500,
    ...over,
  };
}

/** A finding with its own id and fingerprint, as buildReport makes them. */
function make(n: number, over: Partial<Finding> = {}): Finding {
  const fp = `${n}`.padStart(64, '0');
  return finding({ id: findingId(fp), fingerprint: fp, evidence: {}, ...over });
}

function parse(xml: string): XmlElement {
  const root = parseXml(xml);
  expect(root.name).toBe('testsuites');
  return root;
}

function suite(root: XmlElement, route: string): XmlElement {
  const found = root.children.find((s) => s.attrs.name === route);
  if (!found) throw new Error(`no testsuite ${route}; have ${root.children.map((s) => s.attrs.name).join(', ')}`);
  return found;
}

function testcase(root: XmlElement, route: string, name: string): XmlElement {
  const found = suite(root, route).children.find((c) => c.attrs.name === name);
  if (!found) throw new Error(`no testcase ${name} in ${route}`);
  return found;
}

const failureMessages = (tc: XmlElement) => tc.children.filter((c) => c.name === 'failure').map((f) => f.attrs.message);

describe('renderJunit', () => {
  it('starts with the XML declaration and names the root testsuites smokejumper', () => {
    const xml = renderJunit(report([], { pages: [page('/', 375)] }));
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml.endsWith('\n')).toBe(true);
    expect(parse(xml).attrs.name).toBe('smokejumper');
  });

  it('writes one testsuite per route, sorted, with a testcase per check and viewport width', () => {
    const root = parse(renderJunit(report([], { pages: [page('/products', 1440), page('/products', 375), page('/cart', 375)] })));
    expect(root.children.map((s) => `${s.name} ${s.attrs.name}`)).toEqual(['testsuite /cart', 'testsuite /products']);
    expect(suite(root, '/products').children.map((c) => c.attrs.name)).toEqual([
      'overflow@375',
      'duplicate-requests@375',
      'console@375',
      'failed-requests@375',
      'a11y@375',
      'broken-links@375',
      'overflow@1440',
      'duplicate-requests@1440',
      'console@1440',
      'failed-requests@1440',
      'a11y@1440',
      'broken-links@1440',
    ]);
    expect(suite(root, '/cart').children.map((c) => c.attrs.name)).toEqual([
      'overflow@375',
      'duplicate-requests@375',
      'console@375',
      'failed-requests@375',
      'a11y@375',
      'broken-links@375',
    ]);
    const products = suite(root, '/products').children;
    expect(products.every((c) => c.name === 'testcase' && c.attrs.classname === '/products' && c.children.length === 0)).toBe(true);
  });

  it('writes no testcase of a check that the config switched off, so none reads as passed', () => {
    const run = report([]).run;
    const root = parse(renderJunit(report([], { run: { ...run, looked: { checks: ['overflow', 'vitals'], rulesOff: [], off: ['a11y', 'broken-links', 'console', 'duplicate-requests', 'failed-requests'] } }, pages: [page('/cart', 375)] })));
    expect(suite(root, '/cart').children.map((c) => c.attrs.name)).toEqual(['overflow@375']);
  });

  it('keeps the error of a page that did not load when every check with a testcase is off', () => {
    const run = report([]).run;
    const off = ['a11y', 'broken-links', 'console', 'duplicate-requests', 'failed-requests', 'overflow'];
    const gone = make(1, { source: 'page', viewports: [375], route: '/cart', message: 'The page did not load' });
    const root = parse(renderJunit(report([gone], { run: { ...run, looked: { checks: [], rulesOff: [], off } }, pages: [page('/cart', 375)] })));
    expect(testcase(root, '/cart', 'page@375').children.map((c) => [c.name, c.attrs.message])).toEqual([['error', 'The page did not load']]);
  });

  it('writes one testcase set when two page passes share a route and width', () => {
    const root = parse(renderJunit(report([], { pages: [page('/products/[id]', 375, { url: 'http://x/products/1' }), page('/products/[id]', 375, { url: 'http://x/products/2' })] })));
    expect(suite(root, '/products/[id]').children).toHaveLength(6);
  });

  it('puts a <failure> per gating finding in the testcase of its check and width, and none for the rest', () => {
    const clipped = make(1, { source: 'overflow', viewports: [375], message: 'Text is clipped horizontally' });
    const scrolls = make(2, { source: 'overflow', viewports: [375], message: 'Page scrolls sideways' });
    const label = make(3, { source: 'a11y', viewports: [1440], message: 'Form elements must have labels' });
    const known = make(4, { source: 'overflow', viewports: [375], status: 'baseline', gating: false, message: 'known' });
    const minor = make(5, { source: 'console', viewports: [1440], gating: false, message: 'not gating' });
    const root = parse(
      renderJunit(report([clipped, scrolls, label, known, minor], { pages: [page('/products', 375), page('/products', 1440)] })),
    );
    expect(failureMessages(testcase(root, '/products', 'overflow@375'))).toEqual(['Text is clipped horizontally', 'Page scrolls sideways']);
    expect(failureMessages(testcase(root, '/products', 'a11y@1440'))).toEqual(['Form elements must have labels']);
    const failing = suite(root, '/products').children.filter((c) => c.children.length > 0).map((c) => c.attrs.name);
    expect(failing).toEqual(['overflow@375', 'a11y@1440']);
    expect(findAll(root, 'failure')).toHaveLength(3);
  });

  it('fails the testcase of every width a merged finding was seen at', () => {
    const wide = make(1, { source: 'overflow', route: '/compare', viewports: [375, 1440], message: 'Page scrolls sideways' });
    const root = parse(renderJunit(report([wide], { pages: [page('/compare', 375), page('/compare', 1440)] })));
    expect(failureMessages(testcase(root, '/compare', 'overflow@375'))).toEqual(['Page scrolls sideways']);
    expect(failureMessages(testcase(root, '/compare', 'overflow@1440'))).toEqual(['Page scrolls sideways']);
  });

  it('writes the severity as the failure type and the finding details as its text', () => {
    const image = make(7, {
      source: 'failed-requests',
      severity: 'medium',
      route: '/products/[id]',
      url: 'http://localhost:3100/products/1',
      viewports: [375, 1440],
      message: 'GET /images/missing-product.png answered 404',
      request: { method: 'GET', url: 'http://localhost:3100/images/missing-product.png', status: 404, resourceType: 'image' },
      evidence: { requestLog: 'requests/products-id@375.json', trace: 'traces/products-id@375.zip', specFile: 'smokejumper/specs/products-id.md', specLine: 1 },
    });
    delete image.selector;
    const root = parse(renderJunit(report([image], { pages: [page('/products/[id]', 375)] })));
    const [failure] = testcase(root, '/products/[id]', 'failed-requests@375').children;
    expect(failure?.attrs).toEqual({ message: 'GET /images/missing-product.png answered 404', type: 'medium' });
    expect(failure?.text).toBe(
      [
        'GET /images/missing-product.png answered 404',
        `check: failed-requests, severity: medium, finding: ${image.id}`,
        'route: /products/[id]',
        'url: http://localhost:3100/products/1',
        'viewports: 375, 1440',
        'request: GET http://localhost:3100/images/missing-product.png 404',
        'evidence: traces/products-id@375.zip, requests/products-id@375.json',
        'spec: smokejumper/specs/products-id.md:1',
      ].join('\n'),
    );
  });

  it('names the selector and a failed request in the failure text', () => {
    const cors = make(8, {
      source: 'failed-requests',
      selector: 'img.hero',
      request: { method: 'POST', url: 'http://localhost:3100/api/cart', failure: 'net::ERR_FAILED' },
      evidence: { screenshot: 'screenshots/x@375.png' },
    });
    const root = parse(renderJunit(report([cors], { pages: [page('/products', 375)] })));
    const text = testcase(root, '/products', 'failed-requests@375').children[0]?.text.split('\n') ?? [];
    expect(text).toContain('selector: img.hero');
    expect(text).toContain('request: POST http://localhost:3100/api/cart (net::ERR_FAILED)');
    expect(text).toContain('evidence: screenshots/x@375.png');
  });

  it('writes a testcase per flow after the check testcases, sorted by flow id, with its time', () => {
    const root = parse(
      renderJunit(
        report([], {
          pages: [page('/checkout', 1440)],
          flows: [flow({ flowId: 'place-order', durationMs: 2500 }), flow({ flowId: 'apply-coupon', status: 'healed', durationMs: 1250 })],
        }),
      ),
    );
    const names = suite(root, '/checkout').children.map((c) => c.attrs.name);
    expect(names.slice(-2)).toEqual(['flow:apply-coupon', 'flow:place-order']);
    expect(names).toHaveLength(8);
    expect(testcase(root, '/checkout', 'flow:apply-coupon').attrs).toEqual({ name: 'flow:apply-coupon', classname: '/checkout', time: '1.250' });
    expect(testcase(root, '/checkout', 'flow:place-order').children).toEqual([]);
  });

  it('marks skipped flows <skipped/> with the reason, and leaves passed, healed and failed flows without a gating finding plain', () => {
    const root = parse(
      renderJunit(
        report([], {
          pages: [],
          flows: [
            flow({ flowId: 'a-passed' }),
            flow({ flowId: 'b-healed', status: 'healed' }),
            flow({ flowId: 'c-budget', status: 'skipped-budget' }),
            flow({ flowId: 'd-no-model', status: 'skipped-no-model' }),
            flow({ flowId: 'e-failed', status: 'failed' }),
          ],
        }),
      ),
    );
    const checkout = suite(root, '/checkout');
    expect(checkout.children.map((c) => [c.attrs.name, c.children.map((x) => `${x.name}: ${x.attrs.message ?? ''}`)])).toEqual([
      ['flow:a-passed', []],
      ['flow:b-healed', []],
      ['flow:c-budget', ['skipped: skipped-budget: the model or time budget ran out']],
      ['flow:d-no-model', ['skipped: skipped-no-model: a step needs a model and none is configured']],
      ['flow:e-failed', []],
    ]);
    expect(checkout.attrs).toMatchObject({ tests: '5', failures: '0', errors: '0', skipped: '2' });
  });

  it('names the skipped step and says why in the skipped message', () => {
    const root = parse(
      renderJunit(
        report([], {
          pages: [],
          flows: [
            flow({
              flowId: 'f',
              status: 'skipped-no-model',
              steps: [{ index: 0, text: 'Click zebra', status: 'skipped-no-model', reason: 'no visible element is named "zebra"' }],
            }),
          ],
        }),
      ),
    );
    expect(suite(root, '/checkout').children[0]?.children.map((x) => x.attrs.message)).toEqual([
      'skipped-no-model: a step needs a model and none is configured: step 1 "Click zebra": no visible element is named "zebra"',
    ]);
  });

  it('does not say that a step needs a model when several elements have its name', () => {
    const step = { index: 0, text: 'Click api', status: 'skipped-no-model' as const, reason: '"api" matches 2 visible elements', cause: 'ambiguous' as const };
    const root = parse(renderJunit(report([], { pages: [], flows: [flow({ flowId: 'f', status: 'skipped-no-model', steps: [step] })] })));
    expect(suite(root, '/checkout').children[0]?.children.map((x) => x.attrs.message)).toEqual([
      'skipped-ambiguous: a step names more than one element: step 1 "Click api": "api" matches 2 visible elements',
    ]);
  });


  it('never writes a draft flow as a pass when it failed at one width and passed at another', () => {
    const run = (viewport: number, status: 'passed' | 'failed') => flow({ draft: true, flowId: 'two-widths', viewport, status, steps: [] });
    const flows = [run(375, 'failed'), run(1440, 'passed')];
    for (const order of [flows, [...flows].reverse()]) {
      const testcase = renderJunit({ ...report([]), flows: order }).split('\n').filter((l) => l.includes('flow:two-widths') || l.includes('<skipped'));
      expect(testcase).toHaveLength(2);
      expect(testcase[1]).toContain('draft: failed, does not fail the run');
    }
  });

  it('writes a failed flow of a draft spec as skipped, with why it failed and that it does not fail the run', () => {
    const steps: FlowResult['steps'] = [
      { index: 0, text: 'Fill Email with a@b.co', status: 'passed', resolvedBy: 'rules' },
      { index: 1, text: 'Click Place order', status: 'failed', error: 'no element matches' },
    ];
    const at = fingerprint('flow', '/checkout', 'flow:a-step:1');
    const finding = make(0, { id: findingId(at), fingerprint: at, source: 'flow', route: '/checkout', viewports: [1440], message: 'Flow a-step failed at step 2', gating: false });
    const root = parse(
      renderJunit(
        report([finding], {
          pages: [],
          flows: [
            flow({ flowId: 'a-step', draft: true, status: 'failed', steps }),
            flow({ flowId: 'b-expect', draft: true, status: 'failed', steps: [], expect: { text: 'the cart shows 1 item', status: 'failed', error: 'it shows 0' } }),
            flow({ flowId: 'c-error', draft: true, status: 'error', attempts: 0, steps: [], error: 'the page did not load' }),
            flow({ flowId: 'd-passed', draft: true }),
          ],
        }),
      ),
    );
    const checkout = suite(root, '/checkout');
    expect(checkout.children.map((c) => [c.attrs.name, c.children.map((x) => `${x.name}|${x.attrs.message}`)])).toEqual([
      ['flow:a-step', ['skipped|draft: failed, does not fail the run: step 2 "Click Place order": no element matches']],
      ['flow:b-expect', ['skipped|draft: failed, does not fail the run: expected "the cart shows 1 item": it shows 0']],
      ['flow:c-error', ['skipped|draft: failed, does not fail the run: the page did not load']],
      ['flow:d-passed', []],
    ]);
    expect(checkout.attrs).toMatchObject({ tests: '4', failures: '0', errors: '0', skipped: '3' });
  });

  // Final review A7: a flow that never ran because its page did not load, or landed on the login page or another
  // origin (status `error`, attempts 0), has no flow finding (D143), so it used to read as a passed testcase.
  it('writes a flow with status error as an <error type="incomplete"> with its message, counted in errors, never a pass', () => {
    const why = 'the page did not load: net::ERR_CONNECTION_REFUSED';
    const root = parse(
      renderJunit(
        report([], {
          pages: [],
          flows: [flow({ flowId: 'a-passed' }), flow({ flowId: 'b-error', status: 'error', attempts: 0, steps: [], error: why })],
        }),
      ),
    );
    const checkout = suite(root, '/checkout');
    expect(checkout.children.map((c) => [c.attrs.name, c.children.map((x) => `${x.name}|${x.attrs.type}|${x.attrs.message}`)])).toEqual([
      ['flow:a-passed', []],
      ['flow:b-error', [`error|incomplete|flow b-error did not run: ${why}`]],
    ]);
    expect(checkout.attrs).toMatchObject({ tests: '2', failures: '0', errors: '1', skipped: '0' });
    expect(root.attrs).toMatchObject({ errors: '1' });
  });

  it('writes an error flow without a message as an error that says the flow did not run', () => {
    const root = parse(renderJunit(report([], { pages: [], flows: [flow({ flowId: 'x', status: 'error', attempts: 0, steps: [] })] })));
    expect(testcase(root, '/checkout', 'flow:x').children.map((c) => [c.name, c.attrs.type, c.attrs.message])).toEqual([
      ['error', 'incomplete', 'flow x did not run'],
    ]);
  });

  it('counts an error flow once as an error when a gating flow finding also fails its testcase', () => {
    const at = fingerprint('flow', '/checkout', 'flow:place-order:0');
    const f = make(0, { id: findingId(at), fingerprint: at, source: 'flow', route: '/checkout', viewports: [1440], message: 'Flow place-order failed' });
    const root = parse(renderJunit(report([f], { pages: [], flows: [flow({ status: 'error', attempts: 0, steps: [], error: 'boom' })] })));
    const checkout = suite(root, '/checkout');
    expect(checkout.attrs).toMatchObject({ tests: '1', failures: '0', errors: '1' });
  });

  it('attaches a gating flow finding to the testcase of the flow whose step it names', () => {
    const steps: FlowResult['steps'] = [
      { index: 0, text: 'Fill Email with a@b.co', status: 'passed', resolvedBy: 'rules' },
      { index: 1, text: 'Click Place order', status: 'failed', error: 'no element matches' },
    ];
    const atStep = fingerprint('flow', '/checkout', 'flow:place-order:1');
    const atExpect = fingerprint('flow', '/checkout', 'flow:guest:2');
    const stepFinding = make(0, { id: findingId(atStep), fingerprint: atStep, source: 'flow', route: '/checkout', viewports: [1440], message: 'Flow place-order failed at step 2' });
    const expectFinding = make(0, { id: findingId(atExpect), fingerprint: atExpect, source: 'flow', route: '/checkout', viewports: [1440], message: 'Flow guest: expectation failed' });
    const root = parse(
      renderJunit(
        report([stepFinding, expectFinding], {
          pages: [],
          flows: [flow({ flowId: 'place-order', status: 'failed', steps }), flow({ flowId: 'guest', status: 'failed', steps })],
        }),
      ),
    );
    expect(suite(root, '/checkout').children.map((c) => [c.attrs.name, failureMessages(c)])).toEqual([
      ['flow:guest', ['Flow guest: expectation failed']],
      ['flow:place-order', ['Flow place-order failed at step 2']],
    ]);
  });

  it('reports a gating flow finding that matches no flow in a flow@<width> testcase', () => {
    const orphan = fingerprint('flow', '/deals', 'flow:gone:0');
    const lost = make(0, { id: findingId(orphan), fingerprint: orphan, source: 'flow', route: '/deals', viewports: [1440], message: 'Flow gone failed' });
    const root = parse(renderJunit(report([lost], { pages: [], flows: [flow({ route: '/deals', flowId: 'apply-coupon' })] })));
    expect(suite(root, '/deals').children.map((c) => [c.attrs.name, failureMessages(c)])).toEqual([
      ['flow@1440', ['Flow gone failed']],
      ['flow:apply-coupon', []],
    ]);
  });

  it('marks the checks of a page pass that was skipped for time as skipped', () => {
    const root = parse(renderJunit(report([], { pages: [page('/a', 375), page('/a', 1440, { skipped: 'time', status: null })] })));
    const a = suite(root, '/a');
    const skipped = a.children.filter((c) => c.children.some((x) => x.name === 'skipped'));
    expect(skipped.map((c) => c.attrs.name)).toEqual([
      'overflow@1440',
      'duplicate-requests@1440',
      'console@1440',
      'failed-requests@1440',
      'a11y@1440',
      'broken-links@1440',
    ]);
    expect(skipped[0]?.children[0]?.attrs.message).toBe('the time budget ran out before this page pass');
    expect(a.attrs).toMatchObject({ tests: '12', skipped: '6' });
  });

  it('junit marks checks of an unreachable page as errored', () => {
    const unreachable = make(1, {
      source: 'page',
      severity: 'high',
      route: '/slow',
      viewports: [375, 1440],
      message: 'Page did not load: page.goto: Timeout 30000ms exceeded.',
    });
    const real = make(2, { source: 'overflow', route: '/ok', viewports: [375], message: 'Page scrolls sideways' });
    const root = parse(
      renderJunit(
        report([unreachable, real], {
          pages: [page('/slow', 375, { status: null }), page('/slow', 1440, { status: null }), page('/ok', 375)],
        }),
      ),
    );
    const slow = suite(root, '/slow');
    expect(slow.children.map((c) => c.attrs.name)).toEqual([
      'overflow@375',
      'duplicate-requests@375',
      'console@375',
      'failed-requests@375',
      'a11y@375',
      'broken-links@375',
      'overflow@1440',
      'duplicate-requests@1440',
      'console@1440',
      'failed-requests@1440',
      'a11y@1440',
      'broken-links@1440',
    ]);
    for (const tc of slow.children) {
      expect(tc.children.map((c) => [c.name, c.attrs.message, c.attrs.type])).toEqual([
        ['error', 'Page did not load: page.goto: Timeout 30000ms exceeded.', 'high'],
      ]);
    }
    expect(slow.attrs).toMatchObject({ tests: '12', failures: '0', errors: '12', skipped: '0' });
    // Positive control: an ordinary gating finding on another route is still a <failure>, not an <error>.
    expect(failureMessages(testcase(root, '/ok', 'overflow@375'))).toEqual(['Page scrolls sideways']);
    expect(suite(root, '/ok').attrs).toMatchObject({ tests: '6', failures: '1', errors: '0' });
    expect(root.attrs).toMatchObject({ tests: '18', failures: '1', errors: '12' });
  });

  it('marks a check that did not complete an <error> at the width it threw, never a pass (D140)', () => {
    const root = parse(
      renderJunit(
        report([], {
          pages: [page('/cart', 375, { incomplete: ['console'] }), page('/cart', 1440, { incomplete: ['console', 'a11y'] }), page('/ok', 375)],
        }),
      ),
    );
    const errorsOf = (route: string, name: string) => testcase(root, route, name).children.map((c) => [c.name, c.attrs.type]);
    expect(errorsOf('/cart', 'console@375')).toEqual([['error', 'incomplete']]);
    expect(errorsOf('/cart', 'console@1440')).toEqual([['error', 'incomplete']]);
    expect(errorsOf('/cart', 'a11y@1440')).toEqual([['error', 'incomplete']]);
    // the checks that completed at the same widths, and every check on the clean page, still pass
    expect(errorsOf('/cart', 'a11y@375')).toEqual([]);
    expect(errorsOf('/cart', 'overflow@1440')).toEqual([]);
    expect(errorsOf('/ok', 'console@375')).toEqual([]);
    expect(testcase(root, '/cart', 'console@375').children[0]!.attrs.message).toBe('console did not complete: the check threw, or the page stopped answering, while it ran (see the report warnings)');
    expect(suite(root, '/cart').attrs).toMatchObject({ tests: '12', failures: '0', errors: '3' });
    expect(root.attrs).toMatchObject({ tests: '18', failures: '0', errors: '3' });
  });

  it('says of the unread links of a crawl start page that they were not read, not that a check threw', () => {
    const base = report([], { pages: [page('/', 1440, { incomplete: ['links'] })] });
    const root = parse(renderJunit({ ...base, summary: { ...base.summary, exitCode: 3 as const } }));
    expect(testcase(root, '/', 'links@1440').children.map((c) => c.attrs.message)).toEqual([
      'the links of the start page could not be read, so no other page was looked for (see the report warnings)',
    ]);
    expect(testcase(root, 'smokejumper', 'run').children.map((c) => c.attrs.message)).toEqual(['run did not complete: the links of the start page of a crawl could not be read']);
  });

  it('says of a signed-in crawl whose links all left the site that the sign-in may be lost, not that a check threw', () => {
    const base = report([], { pages: [page('/', 1440, { incomplete: ['sign-in'] })] });
    const root = parse(renderJunit({ ...base, summary: { ...base.summary, exitCode: 3 as const } }));
    expect(testcase(root, '/', 'sign-in@1440').children.map((c) => c.attrs.message)).toEqual([
      'every link of the signed-in crawl was sent to another origin, so no linked page was checked; the sign-in may be lost (see the report warnings)',
    ]);
    expect(testcase(root, 'smokejumper', 'run').children.map((c) => c.attrs.message)).toEqual(['run did not complete: every link of a signed-in crawl was sent to another origin, so the sign-in may be lost']);
  });

  it('counts an incomplete check once as an error when a gating finding already fails its testcase', () => {
    const gating = make(1, { source: 'console', viewports: [375], route: '/cart', message: 'Console error' });
    const root = parse(renderJunit(report([gating], { pages: [page('/cart', 375, { incomplete: ['console'] })] })));
    expect(suite(root, '/cart').attrs).toMatchObject({ failures: '0', errors: '1' });
    expect(testcase(root, '/cart', 'console@375').children.map((c) => c.name).sort()).toEqual(['error', 'failure']);
  });

  it('marks a crashed run (exit code 2) an <error> testcase naming the crash, never a green suite (D144)', () => {
    const base = report([], { pages: [page('/a', 375)] });
    const crashed = {
      ...base,
      summary: { ...base.summary, exitCode: 2 as const },
      warnings: ['an earlier warning', 'run stopped early: browser has been closed'],
    };
    const root = parse(renderJunit(crashed));
    const run = testcase(root, 'smokejumper', 'run');
    expect(run.children.map((c) => [c.name, c.attrs.type])).toEqual([['error', 'crashed']]);
    expect(run.children[0]!.attrs.message).toBe('run stopped early: browser has been closed');
    expect(suite(root, 'smokejumper').attrs).toMatchObject({ tests: '1', failures: '0', errors: '1' });
    // the page that did run keeps its own six passing testcases, and the root counts the crash
    expect(suite(root, '/a').attrs).toMatchObject({ tests: '6', failures: '0', errors: '0' });
    expect(root.attrs).toMatchObject({ tests: '7', failures: '0', errors: '1' });
  });

  it('still reports a crash when the stop-early warning is missing', () => {
    const base = report([], { pages: [] });
    const root = parse(renderJunit({ ...base, summary: { ...base.summary, exitCode: 2 as const } }));
    expect(root.attrs).toMatchObject({ errors: '1' });
    expect(testcase(root, 'smokejumper', 'run').children[0]!.attrs.type).toBe('crashed');
  });

  it('writes no run testcase when the run did not crash', () => {
    const root = parse(renderJunit(report([], { pages: [page('/a', 375)], warnings: ['run stopped early: stale text'] })));
    expect(root.children.map((s) => s.attrs.name)).toEqual(['/a']);
    expect(root.attrs).toMatchObject({ errors: '0' });
  });

  describe('an incomplete run (exit code 3)', () => {
    const incomplete = (over: Partial<Report>, summary: Partial<Report['summary']> = {}): Report => {
      const base = report([], over);
      return { ...base, summary: { ...base.summary, exitCode: 3 as const, ...summary } };
    };
    const runCase = (root: XmlElement) => testcase(root, 'smokejumper', 'run').children.map((c) => [c.name, c.attrs.type, c.attrs.message]);

    it('writes a run <error type="incomplete"> when a flow needs a model, so a CI reporter never reads the suite as green; the flow stays skipped', () => {
      const r = incomplete({ pages: [], flows: [flow({ status: 'skipped-no-model' })] }, { flows: { passed: 0, healed: 0, failed: 0, skipped: 1, needModel: 1 } });
      const root = parse(renderJunit(r));
      expect(runCase(root)).toEqual([['error', 'incomplete', 'run did not complete: 1 flow needs a model or a cached action']]);
      expect(suite(root, 'smokejumper').attrs).toMatchObject({ tests: '1', failures: '0', errors: '1', skipped: '0' });
      expect(testcase(root, '/checkout', 'flow:place-order').children.map((c) => c.name)).toEqual(['skipped']);
      expect(root.attrs).toMatchObject({ tests: '2', failures: '0', errors: '1', skipped: '1' });
    });

    it('writes a run error that says the budget ran out when a page pass was skipped for time', () => {
      const root = parse(renderJunit(incomplete({ pages: [page('/a', 375), page('/a', 1440, { skipped: 'time', status: null })] })));
      expect(runCase(root)).toEqual([['error', 'incomplete', 'run did not complete: the budget ran out before the run completed']]);
      expect(root.attrs).toMatchObject({ errors: '1' });
    });

    it('joins every cause with a semicolon', () => {
      const r = incomplete(
        { pages: [page('/a', 375, { incomplete: ['console'] })] },
        { budgetExhausted: true, flows: { passed: 0, healed: 0, failed: 0, skipped: 2, needModel: 2 } },
      );
      expect(runCase(parse(renderJunit(r)))).toEqual([
        [
          'error',
          'incomplete',
          'run did not complete: the budget ran out before the run completed; 1 page pass had a check that did not complete; 2 flows need a model or a cached action',
        ],
      ]);
    });

    it('still writes the run error when no cause is recorded, naming the budget', () => {
      expect(runCase(parse(renderJunit(incomplete({ pages: [page('/a', 375)] }))))).toEqual([['error', 'incomplete', 'run did not complete: the budget ran out before the run completed']]);
    });

    it('says that no page was checked, not that the budget ran out, when the report has no page (a browser that did not start, D424)', () => {
      expect(runCase(parse(renderJunit(incomplete({ pages: [] }))))).toEqual([['error', 'incomplete', 'run did not complete: no page was checked (see the warnings)']]);
    });

    it.each([
      ['exit 0', report([], { pages: [page('/a', 375)] })],
      ['exit 1', report([make(1, { route: '/a', viewports: [375] })], { pages: [page('/a', 375)] })],
    ])('writes no smokejumper suite for %s (control)', (_label, r) => {
      const root = parse(renderJunit(r));
      expect(root.children.map((s) => s.attrs.name)).toEqual(['/a']);
    });

    it('writes the crash suite for exit 2 and never a second run suite (exclusive with exit 3)', () => {
      const base = report([], { pages: [page('/a', 375)], warnings: ['run stopped early: boom'] });
      const root = parse(renderJunit({ ...base, summary: { ...base.summary, exitCode: 2 as const, budgetExhausted: true } }));
      expect(root.children.filter((s) => s.attrs.name === 'smokejumper')).toHaveLength(1);
      expect(runCase(root)).toEqual([['error', 'crashed', 'run stopped early: boom']]);
    });
  });

  it('does not mark a width skipped when another pass of the same route ran at it', () => {
    const root = parse(renderJunit(report([], { pages: [page('/p', 375, { url: 'http://x/p/1' }), page('/p', 375, { url: 'http://x/p/2', skipped: 'time' })] })));
    expect(suite(root, '/p').attrs.skipped).toBe('0');
  });

  it('gives a gating finding on a route with no page pass its own testsuite and testcase', () => {
    const ghost = make(1, { source: 'overflow', route: '/ghost', viewports: [768], message: 'Page scrolls sideways' });
    const root = parse(renderJunit(report([ghost], { pages: [page('/a', 375)] })));
    expect(suite(root, '/ghost').children.map((c) => [c.attrs.name, failureMessages(c)])).toEqual([['overflow@768', ['Page scrolls sideways']]]);
  });

  it('names the testcase after the check alone when a gating finding has no viewport', () => {
    const bare = make(1, { source: 'broken-links', route: '/blog', viewports: [], message: 'Link to /blog/missing-post answered 404' });
    const root = parse(renderJunit(report([bare], { pages: [] })));
    expect(suite(root, '/blog').children.map((c) => [c.attrs.name, failureMessages(c)])).toEqual([['broken-links', ['Link to /blog/missing-post answered 404']]]);
  });

  it('writes the counts and seconds on testsuites and on each testsuite', () => {
    const bad = make(1, { source: 'overflow', route: '/a', viewports: [375] });
    const root = parse(
      renderJunit(
        report([bad], {
          run: { ...report().run, durationMs: 9876 },
          pages: [page('/a', 375, { durationMs: 1200 }), page('/a', 1440, { durationMs: 800 }), page('/b', 375, { durationMs: 450, skipped: 'time' })],
          flows: [flow({ route: '/b', flowId: 'x', status: 'skipped-budget' })],
        }),
      ),
    );
    expect(root.attrs).toEqual({ name: 'smokejumper', tests: '19', failures: '1', errors: '0', skipped: '7', time: '9.876' });
    expect(suite(root, '/a').attrs).toEqual({ name: '/a', tests: '12', failures: '1', errors: '0', skipped: '0', time: '2.000' });
    expect(suite(root, '/b').attrs).toEqual({ name: '/b', tests: '7', failures: '0', errors: '0', skipped: '7', time: '0.450' });
  });

  it('renders a report with nothing in it as an empty testsuites element', () => {
    const root = parse(renderJunit(report([], { pages: [], run: { ...report().run, durationMs: 1234 } })));
    expect(root).toEqual({
      name: 'testsuites',
      attrs: { name: 'smokejumper', tests: '0', failures: '0', errors: '0', skipped: '0', time: '1.234' },
      children: [],
      text: expect.any(String),
    });
  });

  it('escapes & < > " and \' and strips \\u0001 in messages, names and text', () => {
    const nasty = make(1, {
      source: 'console',
      route: '/q&a"<x>',
      viewports: [375],
      message: `Tom & Jerry <script>"x"</script> it's\u0001 done`,
      selector: `a[title="it's"] > b`,
    });
    const xml = renderJunit(report([nasty], { pages: [page('/q&a"<x>', 375)] }));
    expect(xml).not.toContain('\u0001');
    expect(xml).not.toContain('<script>');
    const root = parse(xml);
    const tc = testcase(root, '/q&a"<x>', 'console@375');
    expect(tc.attrs.classname).toBe('/q&a"<x>');
    expect(failureMessages(tc)).toEqual([`Tom & Jerry <script>"x"</script> it's done`]);
    expect(tc.children[0]?.text.split('\n')).toContain(`selector: a[title="it's"] > b`);
  });

  it('keeps newlines and tabs in a failure message attribute', () => {
    const multi = make(1, { source: 'console', viewports: [375], message: 'line one\nline two\tend\r\n' });
    const root = parse(renderJunit(report([multi], { pages: [page('/products', 375)] })));
    expect(failureMessages(testcase(root, '/products', 'console@375'))).toEqual(['line one\nline two\tend\r\n']);
  });

  it('strips every character XML forbids, lone surrogates included, and keeps astral characters', () => {
    const weird = make(1, { source: 'console', viewports: [375], message: 'a\u0000b\u001bc\ud800d\uffffe\ufffe \u{1F600}' });
    const xml = renderJunit(report([weird], { pages: [page('/products', 375)] }));
    expect(failureMessages(testcase(parse(xml), '/products', 'console@375'))).toEqual(['abcde \u{1F600}']);
  });

  it('gives the same output whatever order the page passes come in', () => {
    const pages = [page('/b', 1440), page('/a', 375), page('/b', 375), page('/a', 768)];
    const findings = [make(1, { source: 'a11y', route: '/b', viewports: [375] })];
    expect(renderJunit(report(findings, { pages: [...pages].reverse() }))).toBe(renderJunit(report(findings, { pages })));
  });
});
