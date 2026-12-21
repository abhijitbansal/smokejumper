import { describe, expect, it } from 'vitest';
import type { RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, PERF_RULES, SECURITY_RULES, type PerfRuleId, type SecurityRuleId } from '@smokejumper/spec';
import { defaultChecks } from '@smokejumper/checks';
import { auditBudgets, auditImages, auditRequests, auditUnusedJs, slowLoadIssue, type PerfIssue } from '../../checks/src/perf-audits';
import { auditCookies, auditCors, auditDisclosure, auditDocumentHeaders, documentFacts, type SecurityIssue } from '../../checks/src/security-audits';
import { auditMixedContent, auditPageText, auditRequestUrls } from '../../checks/src/security-content';
import { CLASSIFIED, isAboutPageAsWhole } from '../src/compare/scope';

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
const imageEntry = (n: number) => entry(n, { url: `${origin}/img${n}.png`, resourceType: 'image', bodyBytes: 100 * KB, contentType: 'image/png' });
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
const cookie = (n: number) => ({ name: `session${n}`, secure: false, httpOnly: false, sameSite: false, deletes: false });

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
