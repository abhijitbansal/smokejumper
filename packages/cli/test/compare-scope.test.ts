import axe from 'axe-core';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext, RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, PERF_RULES, SECURITY_RULES, type PerfRuleId, type SecurityRuleId } from '@smokejumper/spec';
import { defaultChecks } from '@smokejumper/checks';
import { AXE_TAGS } from '../../checks/src/a11y';
import { auditBudgets, auditImages, auditRequests, auditUnusedJs, slowLoadIssue, type PerfIssue } from '../../checks/src/perf-audits';
import { auditCookies, auditCors, auditDisclosure, auditDocumentHeaders, documentFacts, type SecurityIssue } from '../../checks/src/security-audits';
import { auditMixedContent, auditPageText, auditRequestUrls } from '../../checks/src/security-content';
import { compareRuns } from '../src/compare/rule';
import { CLASSIFIED, isAboutPageAsWhole } from '../src/compare/scope';
import { finding, run } from './compare-fixture';

/**
 * Which findings are about a page as a whole is held to the real audits. A page that the audit is run on twice, with one thing on it
 * changed (the request, the image, the script, the cookie, the host) and the measure the same, gives a target. The same target on both
 * is a target that names no thing: every page of the site has one group key for that rule. A rule that is added to the audits without a
 * scenario here, or classified against what its audit does, fails.
 */
const origin = 'http://localhost:3000';
const opts = { origin, apiOrigins: [], devServer: false, thresholds: DEFAULT_PERF, longRequests: [] };
const KB = 1024;

const entry = (n: number, over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({ method: 'GET', url: `${origin}/r${n}`, resourceType: 'fetch', phase: 'load', status: 200, ...over });
const image = (n: number, over: Partial<Parameters<typeof auditImages>[0][number]> = {}) => ({
  src: `${origin}/img${n}.png`,
  naturalWidth: 4000,
  naturalHeight: 4000,
  renderedWidth: 100,
  renderedHeight: 100,
  top: 100,
  lazy: false,
  selector: `img.i${n}`,
  ...over,
});
const imageEntry = (n: number) => entry(n, { url: `${origin}/img${n}.png`, resourceType: 'image', bodyBytes: 200 * KB, contentType: 'image/png' });
const imageOpts = { origin, viewportHeight: 800, devicePixelRatio: 1, thresholds: DEFAULT_PERF };

/** the perf audits, each run on the page `n`: the thing on the page changes with `n`, the band and the size do not */
const PERF_SCENARIOS: Record<PerfRuleId, (n: number) => PerfIssue[]> = {
  'oversized-image': (n) => auditImages([image(n)], [imageEntry(n)], imageOpts),
  'uncompressed-text': (n) => auditRequests([entry(n, { contentType: 'application/json', bodyBytes: 20 * KB })], opts),
  'no-cache-static': (n) => auditRequests([entry(n, { resourceType: 'script' })], opts),
  'large-js': (n) => auditRequests([entry(n, { resourceType: 'script', transferBytes: 400 * KB })], opts),
  'heavy-page': (n) => auditRequests([entry(n, { transferBytes: 4000 * KB })], opts),
  'slow-api': (n) => auditRequests([entry(n, { ms: 2000 })], opts),
  'render-blocking': (n) => auditRequests([entry(n, { resourceType: 'script', renderBlocking: true })], opts),
  'lazy-offscreen': (n) => auditImages([image(n, { top: 5000, naturalWidth: 100, naturalHeight: 100 })], [imageEntry(n)], imageOpts),
  'unused-js': (n) => auditUnusedJs([{ url: `${origin}/js${n}.js`, sourceLength: 1_000_000, unused: 900_000 }], { origin, thresholds: DEFAULT_PERF }),
  'slow-load': (n) => [slowLoadIssue(12000 + n, DEFAULT_PERF)].filter((i): i is PerfIssue => i !== null),
  'slow-request': (n) => auditRequests([entry(n, { ms: 7000 })], opts),
  'budget-lcp': (n) => auditBudgets({ lcpMs: 1000 }, { lcpMs: 5000 + n, cls: 0, transferBytes: 0, requests: 0 }),
  'budget-cls': (n) => auditBudgets({ cls: 0.1 }, { lcpMs: null, cls: 0.5 + n, transferBytes: 0, requests: 0 }),
  'budget-transfer': (n) => auditBudgets({ transferKb: 100 }, { lcpMs: null, cls: 0, transferBytes: 500 * KB + n, requests: 0 }),
  'budget-requests': (n) => auditBudgets({ requests: 5 }, { lcpMs: null, cls: 0, transferBytes: 0, requests: 50 + n }),
};

const HEADERS = [
  { name: 'Content-Security-Policy', value: "default-src 'self'; frame-ancestors 'self'" },
  { name: 'X-Content-Type-Options', value: 'nosniff' },
  { name: 'Strict-Transport-Security', value: 'max-age=1' },
  { name: 'Referrer-Policy', value: 'no-referrer' },
];
const without = (name: string) => HEADERS.filter((h) => h.name !== name);
const documentPage = { isHttps: true, devServer: false, metaCsp: false, metaReferrer: false };
const cookie = (n: number) => ({ name: `session${n}`, secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false });

/** the security audits, each on a page with another header, cookie, host or kind of secret for each `n` */
const SECURITY_SCENARIOS: Record<SecurityRuleId, (n: number) => SecurityIssue[]> = {
  'secret-in-url': (n) => auditRequestUrls([`https://h${n}.test/AKIAIOSFODNN7EXAMPLE`], { pageOrigin: 'https://localhost:3000', apiOrigins: [] }),
  'secret-in-page': (n) => auditPageText({ html: n === 0 ? 'AKIAIOSFODNN7EXAMPLE' : 'xoxb-1234567890-abcdefghijkl', consoleTexts: [] }),
  'mixed-content': (n) => auditMixedContent({ pageUrl: 'https://localhost:3000/', upgradesInsecure: false, subresources: [`http://h${n}.test/a.js`], formActions: [], requests: [] }),
  'cookie-flags': (n) => auditCookies([cookie(n)], true),
  'missing-headers': (n) => auditDocumentHeaders(documentFacts(n === 0 ? without('Content-Security-Policy') : without('X-Content-Type-Options')), documentPage),
  'open-cors': (n) => auditCors([{ subject: `api${n}.test`, path: '/x', allowOrigin: '*', allowCredentials: 'true' }]),
  'server-disclosure': (n) => auditDisclosure(new Set([n === 0 ? 'server' : 'x-powered-by'])),
};

/** the target of the rule on page 0 and on page 1; undefined when the audit raised nothing (a scenario that proves nothing) */
const targets = (issues: [Array<{ ruleId: string; target: string }>, Array<{ ruleId: string; target: string }>], rule: string): [string | undefined, string | undefined] => [
  issues[0].find((i) => i.ruleId === rule)?.target,
  issues[1].find((i) => i.ruleId === rule)?.target,
];

/**
 * The axe rules that the a11y check runs and whose selector matches one element that a document has once: the document element, the
 * body or a meta tag of its head. The finding of such a rule has the same target on every page (`<rule> html`), so every page has one
 * group key for it, as for a slow load. The selector is what axe reports for the node of that rule on any page.
 */
const DOCUMENT_SELECTORS: Readonly<Record<string, string>> = {
  'aria-hidden-body': 'body',
  bypass: 'html',
  'css-orientation-lock': 'html',
  'document-title': 'html',
  'html-has-lang': 'html',
  'html-lang-valid': 'html',
  'html-xml-lang-mismatch': 'html',
  'landmark-one-main': 'html',
  'meta-refresh': 'meta[http-equiv="refresh"]',
  'meta-viewport': 'meta[name="viewport"]',
  'meta-viewport-large': 'meta[name="viewport"]',
  'page-has-heading-one': 'html',
};

/**
 * Rules whose selector is `html` but that axe matches only inside a child frame (`frameFocusableContentMatches` is false for the
 * initiator, the top document): their node is the document of a frame, and the target is the frame's selector then `html`, which names
 * the frame, a thing.
 */
const ONLY_IN_FRAMES: readonly string[] = ['frame-focusable-content'];

/** The rules of axe that are enabled, with the selector each one matches (`axe._audit` is where axe keeps them; it is not typed). */
function enabledAxeRules(): Array<{ id: string; selector: string }> {
  const audit = (axe as unknown as { _audit: { rules: Array<{ id: string; selector?: string }> } })._audit;
  const enabled = new Set(axe.getRules(AXE_TAGS).map((r) => r.ruleId));
  return audit.rules.filter((r) => enabled.has(r.id)).map((r) => ({ id: r.id, selector: r.selector ?? '*' }));
}

/** Every comma-separated part of the selector names the document element, the body (alone) or a meta tag. */
const matchesOneElementOfADocument = (selector: string): boolean => selector.split(',').every((part) => /^\s*(html|body|meta)(\[|:not\(html \*\)|\s*$)/.test(part));

/** The target that the real a11y check makes of a violation of `rule` at `selector`: its session is run on a page that gives axe's answer. */
async function a11yTarget(rule: string, selector: string): Promise<string | undefined> {
  const check = defaultChecks.find((c) => c.id === 'a11y');
  if (check === undefined) throw new Error('no a11y check in the default set');
  const session = check.create({ suppressions: [] } as unknown as CheckContext);
  const answer = [{ id: rule, impact: 'serious', help: 'help', helpUrl: 'https://example.test', nodes: [{ selector, html: '<x>', suppressedIdx: -1 }] }];
  const page = { evaluate: async (script: string) => (script === axe.source ? undefined : answer) } as unknown as Page;
  await session.collect(page);
  return (await session.evaluate()).find((f) => f.details?.ruleId === rule)?.target;
}

describe('R3: an accessibility rule whose node is always the document is about a page as a whole', () => {
  // axe cannot run in the unit project (no DOM): what these tests hold is axe's own table of rules, and what the a11y session makes
  // of an answer that has the selector of that table. That axe reports that selector on two real pages is
  // `packages/checks/test/a11y-document-targets.browser.test.ts`, which the lead runs.
  it('the rules that axe runs and that match one element of a document are the rules of the table, apart from the ones that match in a frame only', () => {
    const found = enabledAxeRules()
      .filter((r) => matchesOneElementOfADocument(r.selector) && !ONLY_IN_FRAMES.includes(r.id))
      .map((r) => r.id);
    expect(found.sort()).toEqual(Object.keys(DOCUMENT_SELECTORS).sort());
    expect([...CLASSIFIED.a11y].sort()).toEqual(Object.keys(DOCUMENT_SELECTORS).sort());
    expect(enabledAxeRules().filter((r) => ONLY_IN_FRAMES.includes(r.id)).map((r) => r.selector)).toEqual(['html:not(html *)']);
  });

  it.each(Object.entries(DOCUMENT_SELECTORS))('%s: the target the a11y check makes is the rule and the selector alone, and the rule is about a page as a whole', async (rule, selector) => {
    expect(await a11yTarget(rule, selector)).toBe(`${rule} ${selector}`);
    expect(isAboutPageAsWhole({ source: 'a11y', rule })).toBe(true);
  });

  it.each([
    ['image-alt', 'img.logo', 'img.hero'],
    ['color-contrast', '.price', '.title'],
    ['button-name', '#buy', '#cancel'],
    ['frame-focusable-content', 'iframe#one html', 'iframe#two html'],
  ])('%s (control): another element gives another target, and the rule names a thing', async (rule, first, second) => {
    expect(await a11yTarget(rule, first)).not.toBe(await a11yTarget(rule, second));
    expect(isAboutPageAsWhole({ source: 'a11y', rule })).toBe(false);
  });

  it('a page that has no title now fails the run now and did not then, though another page had none then', () => {
    const title = (id: string, route: string) => finding({ id, source: 'a11y', rule: 'document-title', route, gating: true, severity: 'high', groupKey: 'gk-document-title' });
    const then = run({ routes: ['/', '/checkout'], findings: [title('t1', '/checkout')] });
    const now = run({ routes: ['/', '/checkout'], findings: [title('n1', '/')] });
    expect(compareRuns(then, now).nowGating.map((p) => p.findings.map((f) => f.id))).toEqual([['n1']]);
  });

  it('a rule of axe that is not about a document does not: a page with an unlabelled button that failed on another page then is still there (control)', () => {
    const button = (id: string, route: string) => finding({ id, source: 'a11y', rule: 'button-name', route, gating: true, severity: 'high', groupKey: 'gk-button-name' });
    const then = run({ routes: ['/', '/checkout'], findings: [button('t1', '/checkout')] });
    const now = run({ routes: ['/', '/checkout'], findings: [button('n1', '/')] });
    expect(compareRuns(then, now).nowGating).toEqual([]);
  });
});

describe('which findings are about a page as a whole, held to the real audits', () => {
  it.each(PERF_RULES.map((rule) => [rule] as const))('perf %s: the rule is about a page as a whole exactly when its audit gives one target to two pages', (rule) => {
    const [a, b] = targets([PERF_SCENARIOS[rule](0), PERF_SCENARIOS[rule](1)], rule);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(isAboutPageAsWhole({ source: 'perf', rule })).toBe(a === b);
  });

  it.each(SECURITY_RULES.map((rule) => [rule] as const))('security %s: its audit names a thing, so it is judged for the whole problem', (rule) => {
    const [a, b] = targets([SECURITY_SCENARIOS[rule](0), SECURITY_SCENARIOS[rule](1)], rule);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
    expect(isAboutPageAsWhole({ source: 'security', rule })).toBe(false);
  });

  it('the rules about a page as a whole are the slow load, the heavy page and the four budgets', () => {
    const whole = PERF_RULES.filter((rule) => isAboutPageAsWhole({ source: 'perf', rule }));
    expect([...whole].sort()).toEqual(['budget-cls', 'budget-lcp', 'budget-requests', 'budget-transfer', 'heavy-page', 'slow-load']);
  });

  it('every rule of the audits has a scenario here and a place in the table, so that a new rule fails until it is classified', () => {
    expect(Object.keys(PERF_SCENARIOS).sort()).toEqual([...PERF_RULES].sort());
    expect([...CLASSIFIED.perf].sort()).toEqual([...PERF_RULES].sort());
    expect(Object.keys(SECURITY_SCENARIOS).sort()).toEqual([...SECURITY_RULES].sort());
    expect([...CLASSIFIED.security].sort()).toEqual([...SECURITY_RULES].sort());
  });

  it('every check of the default set, and the flow and the page, has a place in the table', () => {
    expect([...CLASSIFIED.sources].sort()).toEqual([...new Set([...defaultChecks.map((c) => c.id), 'flow', 'page'])].sort());
  });

  it.each(['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links', 'vitals', 'flow', 'page'])('a finding of %s names a thing: its target holds a selector, a message, a link or a request', (source) => {
    expect(isAboutPageAsWhole({ source: source as never, rule: 'color-contrast' })).toBe(false);
    expect(isAboutPageAsWhole({ source: source as never, rule: null })).toBe(false);
  });

  it('a rule or a source that this version does not know is judged for the whole problem', () => {
    expect(isAboutPageAsWhole({ source: 'perf', rule: 'a-rule-of-a-later-version' })).toBe(false);
    expect(isAboutPageAsWhole({ source: 'perf', rule: null })).toBe(false);
    expect(isAboutPageAsWhole({ source: 'a-source-of-a-later-version' as never, rule: 'slow-load' })).toBe(false);
  });
});
