/**
 * What a real browser cannot be made to do on demand: a header read that fails, one that never settles, and two that
 * settle in the reverse of the order the responses arrived in. A fake page stands for Playwright's here.
 */
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildReport, type CheckContext, type RawFinding } from '@smokejumper/core';
import { HEADER_SETTLE_MS, security } from '../src/security';
import { MAX_CONSOLE_CHARS, MAX_CONSOLE_MESSAGE_CHARS } from '../src/security-content';

const CUT_WARNING = 'security: console messages over 20,000 characters, or 2 MB in all, were cut before the scan';

type Headers = Array<{ name: string; value: string }>;

const mainFrame = {};

interface Fake {
  page: Page;
  respond(headers: Promise<Headers>): void;
  /** A response of another URL, and the request of it that the browser reports. */
  load(from: string, headers: Headers): void;
  log(text: string): void;
}

const EMPTY_DOM = { html: '', truncated: false, ignoredText: '', metaCsp: false, metaUpgrades: false, metaReferrer: false, subresources: [], formActions: [], protects: false };

/** `read`: what the DOM read gives back. The page controls that: it runs in the page's own world. */
function fakePage(url = 'http://app.test/a', read: unknown = EMPTY_DOM): Fake {
  const handlers: Record<string, (event: unknown) => void> = {};
  const onResponse = (response: unknown) => handlers['response']?.(response);
  const page = {
    on: (event: string, handler: (event: unknown) => void) => {
      handlers[event] = handler;
    },
    url: () => url,
    mainFrame: () => mainFrame,
    evaluate: () => Promise.resolve(read),
  } as unknown as Page;
  return {
    page,
    log: (text) => handlers['console']?.({ text: () => text }),
    respond: (headers) =>
      onResponse({
        url: () => url,
        status: () => 200,
        request: () => ({ isNavigationRequest: () => true, frame: () => mainFrame }),
        headersArray: () => headers,
      }),
    load: (from, headers) => {
      handlers['request']?.({ url: () => from, isNavigationRequest: () => false, frame: () => mainFrame });
      onResponse({
        url: () => from,
        status: () => 200,
        request: () => ({ isNavigationRequest: () => false, frame: () => mainFrame }),
        headersArray: () => Promise.resolve(headers),
      });
    },
  };
}

const session = (origin = 'http://app.test', apiOrigins: string[] = []) =>
  security.create({ origin, apiOrigins, devServer: false, suppressions: [] } as unknown as CheckContext);
/** The report rows one session gives: what a fingerprint or a group key could merge is merged here. */
const reportRows = (findings: RawFinding[]) =>
  buildReport(
    {
      pages: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-15T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      findings: findings.map((f) => ({ ...f, route: '/a', url: 'https://app.test/a', viewport: 1440, evidence: {} })),
    },
    { toolVersion: '1.2.3', runId: 'r1', mode: 'crawl', baseURL: 'https://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
    { baseline: null, specs: [] },
  ).findings.filter((f) => f.source === 'security');
const COMPLETE: Headers = [
  { name: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { name: 'X-Content-Type-Options', value: 'nosniff' },
  { name: 'Referrer-Policy', value: 'no-referrer' },
];

afterEach(() => void vi.useRealTimers());

describe('security session', () => {
  it('turns a header read that fails into a warning without the error text, and keeps what it did read', async () => {
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    respond(Promise.resolve([{ name: 'X-Powered-By', value: 'x' }, ...COMPLETE]));
    respond(Promise.reject(new Error('Target closed while reading https://app.test/?token=abc')));
    await check.collect(page);
    expect((await check.evaluate()).map((f) => f.target)).toEqual(['server-disclosure x-powered-by']);
    expect(check.warnings?.()).toEqual(['security: response headers of 1 response(s) could not be read']);
  });

  it(`gives up on a header read after ${HEADER_SETTLE_MS} ms, claims nothing about that document and says so`, async () => {
    vi.useFakeTimers();
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    respond(new Promise<Headers>(() => undefined));
    let done = false;
    const collected = check.collect(page).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(HEADER_SETTLE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await collected;
    expect(await check.evaluate()).toEqual([]);
    expect(check.warnings?.()).toEqual(['security: response headers of 1 response(s) could not be read']);
  });

  it.each([
    ['https', ['cookie-flags: the cookie "visitor" is set without Secure', 'missing-headers: the document response has no Strict-Transport-Security']],
    ['http', []],
  ])('asks for Secure and HSTS by the scheme of the page it ended on: %s', async (scheme, expected) => {
    const { page, respond } = fakePage(`${scheme}://app.test/a`);
    const check = session(`${scheme}://app.test`);
    await check.setup(page);
    respond(Promise.resolve([...COMPLETE, { name: 'set-cookie', value: `theme=dark\nvisitor=${'0f'.repeat(16)}` }]));
    await check.collect(page);
    expect((await check.evaluate()).map((f) => f.message)).toEqual(expected);
  });

  // a fingerprint holds no rule, so the target has to: else one finding replaces the other
  it('keeps two rules apart in the report when they name the same thing', async () => {
    const { page, respond, load } = fakePage('https://app.test/a');
    const check = session('https://app.test', ['http://api.test']);
    await check.setup(page);
    respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }, { name: 'set-cookie', value: `server=${'0f'.repeat(16)}` }, { name: 'Server', value: 'nginx/1.2' }]));
    load('http://api.test/v1/x', [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Credentials', value: 'true' }]);
    await check.collect(page);
    expect(reportRows(await check.evaluate()).map((f) => [f.details?.ruleId, f.details?.subject]).sort()).toEqual([
      ['cookie-flags', 'server'],
      ['mixed-content', 'api.test'],
      ['open-cors', 'api.test'],
      ['server-disclosure', 'server'],
    ]);
  });

  // the rules that fold a build hash in a CSS class or a file name must not fold a cookie name or a host
  it('keeps two cookie names, two hosts and a path secret apart in the report', async () => {
    const { page, respond, load } = fakePage('https://app.test/a');
    const check = session('https://app.test');
    await check.setup(page);
    const cookie = (name: string) => ({ name: 'set-cookie', value: `${name}=x` });
    respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }, cookie('sid'), cookie('sid__a1b2c'), cookie('sid__D3e4f')]));
    const jwt = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');
    load('http://cdn-deadbeef1.test/a.png', []);
    load('http://cdn-cafebabe2.test/a.png', []);
    load(`https://t.test/v/${jwt}`, []);
    load(`https://t.test/p?jwt=${jwt}`, []);
    await check.collect(page);
    const rows = reportRows(await check.evaluate());
    expect(rows.map((f) => [f.details?.ruleId, f.details?.subject]).sort()).toEqual([
      ['cookie-flags', 'sid'],
      ['cookie-flags', 'sid__D3e4f'],
      ['cookie-flags', 'sid__a1b2c'],
      ['mixed-content', 'cdn-cafebabe2.test'],
      ['mixed-content', 'cdn-deadbeef1.test'],
      ['secret-in-url', 't.test'],
      ['secret-in-url', 't.test'],
    ]);
    expect(new Set(rows.map((f) => f.fingerprint)).size).toBe(rows.length);
    expect(new Set(rows.map((f) => f.groupKey)).size).toBe(rows.length);
  });

  // docs/checks.md: at most 20 findings per rule and 60 in all, every rule's first before any rule's second
  it('lists 60 findings in all, the rules taking turns, and counts the rest per rule in a warning', async () => {
    const { page, respond, load, log } = fakePage('https://app.test/a');
    const check = session('https://app.test');
    await check.setup(page);
    const indexes = Array.from({ length: 25 }, (_, i) => String(i).padStart(2, '0'));
    respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }, ...indexes.map((i) => ({ name: 'set-cookie', value: `c${i}_sid=x` }))]));
    for (const i of indexes) load(`https://t${i}.third.test/p?api_key=fixturevalue0123456789`, []);
    for (const i of indexes) load(`http://m${i}.third.test/a.png`, []);
    // six kinds of secret that a page can hold: one finding each
    for (const secret of ['AK' + 'IA' + 'A1B2C3D4E5F6G7H8', 'gh' + 'p_' + 'a1B2'.repeat(9), 'sk' + '_live_' + 'a1B2'.repeat(6), 'xo' + 'xb-' + '1234567890-abcdefghij', 'AI' + 'za' + 'a1B2_'.repeat(7), `-----BEGIN PRIVATE KEY-----\n${'MIIB'.repeat(12)}`]) log(secret);
    await check.collect(page);
    const listed = await check.evaluate();
    const perRule = (rule: string): number => listed.filter((f) => f.details?.ruleId === rule).length;
    // 81 found: 25 + 6 + 25 + 25. Six turns of the four rules take 24; twelve turns of the three that have more take 36
    expect(listed).toHaveLength(60);
    expect(['secret-in-url', 'secret-in-page', 'mixed-content', 'cookie-flags'].map(perRule)).toEqual([18, 6, 18, 18]);
    expect(check.warnings?.()).toEqual([
      'security: secret-in-url: 7 more finding(s) on this page are not listed (at most 20 per rule and 60 per page)',
      'security: mixed-content: 7 more finding(s) on this page are not listed (at most 20 per rule and 60 per page)',
      'security: cookie-flags: 7 more finding(s) on this page are not listed (at most 20 per rule and 60 per page)',
    ]);
  });

  describe('capped', () => {
    it('names the rules that have findings left out of the list, and not the check', async () => {
      const { page, respond, load } = fakePage('https://app.test/a');
      const check = session('https://app.test');
      await check.setup(page);
      respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }]));
      for (let i = 0; i < 25; i += 1) load(`http://m${String(i).padStart(2, '0')}.third.test/a.png`, []);
      await check.collect(page);
      await check.evaluate();
      expect(check.capped?.()).toEqual(['mixed-content']);
    });

    it('names nothing when every finding is listed', async () => {
      const { page, respond } = fakePage('https://app.test/a');
      const check = session('https://app.test');
      await check.setup(page);
      respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }]));
      await check.collect(page);
      await check.evaluate();
      expect(check.capped?.()).toEqual([]);
    });

    it.each([
      ['a page HTML over 2 MB', { ...EMPTY_DOM, truncated: true }],
      ['a DOM read that gave an unexpected result', null],
    ])('names the check when it read %s', async (_name, read) => {
      const fake = fakePage('http://app.test/a', read);
      const check = session();
      await check.setup(fake.page);
      fake.respond(Promise.resolve(COMPLETE));
      await check.collect(fake.page);
      await check.evaluate();
      expect(check.capped?.()).toEqual(['security']);
    });

    it('names the check when response headers could not be read', async () => {
      const { page, respond } = fakePage();
      const check = session();
      await check.setup(page);
      respond(Promise.reject(new Error('Target closed')));
      await check.collect(page);
      await check.evaluate();
      expect(check.capped?.()).toEqual(['security']);
    });

    it('names the check when the console was cut', async () => {
      const { page, log } = fakePage('http://app.test/a');
      const check = session();
      await check.setup(page);
      log('x'.repeat(MAX_CONSOLE_MESSAGE_CHARS + 1));
      await check.collect(page);
      await check.evaluate();
      expect(check.capped?.()).toEqual(['security']);
    });
  });

  it('shortens an opaque run in the path that open-cors shows', async () => {
    const { page, load } = fakePage('http://app.test/a');
    const check = session('http://app.test', ['http://api.test']);
    await check.setup(page);
    load(`http://api.test/reset/${'a1B2'.repeat(6)}`, [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Credentials', value: 'true' }]);
    await check.collect(page);
    expect((await check.evaluate()).filter((f) => f.details?.ruleId === 'open-cors').map((f) => f.message)).toEqual([
      'open-cors: api.test/reset/REDACTED answers Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true',
    ]);
  });

  // the subjects a spec's ignore glob meets for the two grouped rules: a host, or `same-origin`
  it('suppresses a grouped row by its host or by same-origin', async () => {
    const { page, respond, load } = fakePage('https://app.test/a');
    const suppressions = [{ pattern: 'mixed-content img.test' }, { pattern: 'open-cors same-origin' }];
    const check = security.create({ origin: 'https://app.test', devServer: false, suppressions } as unknown as CheckContext);
    await check.setup(page);
    respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }, { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Credentials', value: 'true' }]));
    load('http://img.test/a.png', []);
    load('http://cdn.test/b.js', []);
    await check.collect(page);
    expect((await check.evaluate()).map((f) => [f.target, f.suppressedBy?.pattern])).toEqual([
      ['mixed-content cdn.test', undefined],
      ['mixed-content img.test', 'mixed-content img.test'],
      ['open-cors same-origin', 'open-cors same-origin'],
    ]);
  });

  // the check is advisory: a page must not be able to make it throw, which would fail the run's exit code
  describe('a hostile page', () => {
    const SERVER: Headers = [{ name: 'X-Powered-By', value: 'x' }];
    // built from parts, so no committed file holds a secret-shaped string
    const AWS = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
    const run = async (read: unknown, act: (fake: Fake) => void, ctx: ReturnType<typeof session> = session()) => {
      const fake = fakePage('http://app.test/a', read);
      await ctx.setup(fake.page);
      act(fake);
      await ctx.collect(fake.page);
      return { targets: (await ctx.evaluate()).map((f) => f.target), warnings: ctx.warnings?.() };
    };

    it.each([
      ['nothing', null],
      ['a number for the HTML', { ...EMPTY_DOM, html: 42 }],
      ['no list of resources', { ...EMPTY_DOM, subresources: 'http://x.test/' }],
      ['a form action that is not a string', { ...EMPTY_DOM, formActions: [1] }],
      ['more resources than the read can return', { ...EMPTY_DOM, subresources: Array.from({ length: 501 }, (_, i) => `http://h${i}.test/a`) }],
      // the read cuts both in the page, with a `slice` that the page can replace
      ['more HTML than the read can return', { ...EMPTY_DOM, html: 'x'.repeat(2_000_001) }],
      ['more ignored text than the read can return', { ...EMPTY_DOM, ignoredText: 'x'.repeat(2_000_001) }],
    ])('a DOM read that gives %s is a warning, and the rest is still reported', async (_name, read) => {
      expect(await run(read, (fake) => fake.respond(Promise.resolve(SERVER)))).toEqual({
        targets: ['server-disclosure x-powered-by'],
        warnings: ['security: the page could not be read: it gave an unexpected result'],
      });
    });

    it('cuts the text of an error that the page makes the DOM read throw, after masking it', async () => {
      const fake = fakePage('http://app.test/a');
      const page = Object.assign(fake.page, { evaluate: () => Promise.reject(new Error(`${'x'.repeat(40)} ${'gh' + 'p_' + 'a1B2'.repeat(9)} ${'y'.repeat(100_000)}`)) });
      const check = session();
      await check.setup(page);
      await check.collect(page);
      const [warning] = check.warnings?.() ?? [];
      expect(warning).toMatch(/^security: the page could not be read: x{40} ghp_…REDACTED y{445}…\[\+99555 characters #[0-9a-f]{8}\]$/);
    });

    it('a header list that cannot be read through is a warning and no unhandled rejection', async () => {
      expect(await run(EMPTY_DOM, (fake) => fake.respond(Promise.resolve([null] as unknown as Headers)))).toEqual({
        targets: [],
        warnings: ['security: response headers of 1 response(s) could not be read'],
      });
    });

    it('scans the start of a long console message and says that it cut it', async () => {
      const out = await run(EMPTY_DOM, (fake) => {
        fake.log(`${AWS} ${'x'.repeat(MAX_CONSOLE_MESSAGE_CHARS)}`);
        fake.log(`${'x'.repeat(MAX_CONSOLE_MESSAGE_CHARS)} ${'gh' + 'p_' + 'a1B2'.repeat(9)}`);
      });
      expect(out).toEqual({ targets: ['secret-in-page aws-access-key-id'], warnings: [CUT_WARNING] });
    });

    it('stops at the total cap of the console and says so', async () => {
      const out = await run(EMPTY_DOM, (fake) => {
        for (let i = 0; i < MAX_CONSOLE_CHARS / MAX_CONSOLE_MESSAGE_CHARS; i += 1) fake.log('x'.repeat(MAX_CONSOLE_MESSAGE_CHARS));
        fake.log(AWS);
      });
      expect(out).toEqual({ targets: [], warnings: [CUT_WARNING] });
    });

    it('gives up on a DOM read after 15 seconds, as a heavy page on a CI runner needs more than 5, says so and reports the rest', async () => {
      vi.useFakeTimers();
      const fake = fakePage('http://app.test/a');
      const page = Object.assign(fake.page, { evaluate: () => new Promise(() => undefined) });
      const check = session();
      await check.setup(page);
      fake.respond(Promise.resolve(SERVER));
      let done = false;
      const collected = check.collect(page).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(14_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await collected;
      expect((await check.evaluate()).map((f) => f.target)).toEqual(['server-disclosure x-powered-by']);
      expect(check.warnings?.()).toEqual(['security: the page could not be read: it gave no answer in 15000 ms']);
    });

    // the list of API origins is read by the URL rule alone here, so it stands for a rule that has a bug
    it('keeps the findings of the other rules when one rule throws, and names it', async () => {
      const apiOrigins = { includes: () => { throw new Error('boom'); } };
      const ctx = security.create({ origin: 'http://app.test', apiOrigins, devServer: false, suppressions: [] } as unknown as CheckContext);
      const out = await run(EMPTY_DOM, (fake) => {
        fake.respond(Promise.resolve(SERVER));
        fake.load('http://third.test/a?q=1', []);
      }, ctx);
      expect(out.targets).toContain('server-disclosure x-powered-by');
      // the response of that request asks the same list, so its headers are one unread response too
      expect(out.warnings).toEqual(['security: secret-in-url: no findings, the rule failed: boom', 'security: response headers of 1 response(s) could not be read']);
    });

    it('turns a throw while the findings are worked out into a warning', async () => {
      const broken = security.create({ origin: 'http://app.test', devServer: false, suppressions: [null] } as unknown as CheckContext);
      const out = await run(EMPTY_DOM, (fake) => fake.respond(Promise.resolve(SERVER)), broken);
      expect(out.targets).toEqual([]);
      expect(out.warnings).toEqual([expect.stringContaining('security: no findings, the check failed: ')]);
    });
  });

  it('takes the document that arrived last, whatever order the header reads settle in', async () => {
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    let settleFirst: (headers: Headers) => void = () => undefined;
    respond(new Promise<Headers>((resolve) => (settleFirst = resolve))); // the first document, with no security header
    respond(Promise.resolve(COMPLETE)); // the document the page ended on
    await Promise.resolve();
    settleFirst([]);
    await check.collect(page);
    expect(await check.evaluate()).toEqual([]);
    expect(check.warnings?.()).toEqual([]);
  });
});
