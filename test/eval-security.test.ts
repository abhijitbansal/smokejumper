import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { auditDocumentHeaders, documentFacts } from '../packages/checks/src/security-audits.ts';
import { SECURITY_RULES } from '../packages/spec/src/security.ts';
import {
  SECURITY_RULE_IDS,
  gateSecurity,
  lintHeldOutSecurity,
  lintManifest,
  scorePerf,
  scoreRun,
  scoreSecurity,
  type EvalFinding,
  type ManifestItem,
  type ScorePage,
} from '../scripts/eval-score.ts';

const bug = (over: Partial<ManifestItem> = {}): ManifestItem => ({
  id: 'bug-overflow',
  route: '/products',
  check: 'overflow',
  expected: 'finding',
  modes: ['crawl', 'run'],
  match: { selectorIncludes: 'card' },
  ...over,
});
const finding = (over: Partial<EvalFinding> = {}): EvalFinding => ({
  source: 'overflow',
  route: '/products',
  viewports: [375],
  status: 'new',
  gating: true,
  message: 'Text is clipped',
  selector: 'li.card > h2',
  ...over,
});
// an advisory finding: never gating, never carrying a selector; the rule id is in details
const advisory = (source: string, route: string, ruleId: string): EvalFinding =>
  finding({ source, route, gating: false, selector: undefined, message: 'x', details: { ruleId } });
const securityFinding = (route: string, rule: string): EvalFinding => advisory('security', route, rule);
const securityBug = (id: string, route: string, rule: string): ManifestItem => bug({ id, route, check: 'security', match: { rule } });
const securityTrap = (id: string, route: string, rule: string): ManifestItem => ({ ...securityBug(id, route, rule), expected: 'no-finding' });
const perfBug = bug({ id: 'bug-perf', check: 'perf', match: { rule: 'large-js' } });
const perfFinding = advisory('perf', '/products', 'large-js');

const ROUTES = ['/', '/products', '/about', '/a', '/security/missing-headers', '/security/open-cors', '/security/ok'];
const pages: ScorePage[] = ROUTES.map((route) => ({ route, viewport: 1440, status: 200 }));
const report = (findings: EvalFinding[]) => ({ findings, pages, summary: { exitCode: 1 } });

describe('the security section of eval', () => {
  // one item per rule id would pass while three of the four headers go unchecked
  it.each(['content-security-policy', 'frame-protection', 'x-content-type-options', 'referrer-policy'])(
    'the planted manifest misses a bug when the %s rule breaks',
    (header) => {
      const route = '/security/missing-headers';
      const all = readFileSync(new URL('../fixtures/buggy-shop/manifest.json', import.meta.url), 'utf8');
      const planted = (JSON.parse(all) as ManifestItem[]).filter((i) => i.route === route && i.check === 'security');
      // what the check says about a response with no header at all
      const bare = auditDocumentHeaders(documentFacts([]), { isHttps: false, devServer: false, metaCsp: false, metaReferrer: false });
      const found = (issues: typeof bare) => issues.map((i) => ({ ...advisory('security', route, i.ruleId), message: i.message }));
      expect(scoreSecurity(report(found(bare)), planted, 'run').missed).toEqual([]);
      expect(scoreSecurity(report(found(bare.filter((i) => i.target !== header))), planted, 'run').missed).toHaveLength(1);
    },
  );

  it('SECURITY_RULE_IDS is the rule list of the spec package', () => {
    expect([...SECURITY_RULE_IDS]).toEqual([...SECURITY_RULES]);
  });

  it('keeps every security finding and security item out of the gate score', () => {
    const opts = { mode: 'crawl' as const, flows: false, model: false };
    const manifest = [bug(), securityBug('bug-security-missing-headers', '/security/missing-headers', 'missing-headers')];
    const withSecurity = scoreRun(report([finding(), securityFinding('/', 'missing-headers')]), manifest, opts);
    expect(withSecurity).toEqual(scoreRun(report([finding()]), [bug()], opts));
  });

  it('scores a found bug, a missed bug, an unplanted finding and a trap hit apart from the gate', () => {
    const manifest = [
      securityBug('bug-a', '/security/missing-headers', 'missing-headers'),
      securityBug('bug-b', '/security/open-cors', 'open-cors'),
      securityTrap('trap-a', '/security/ok', 'cookie-flags'),
    ];
    const findings = [
      securityFinding('/security/missing-headers', 'missing-headers'),
      securityFinding('/security/missing-headers', 'missing-headers'), // four headers are four findings of one planted bug
      securityFinding('/about', 'server-disclosure'), // planted nowhere
      securityFinding('/security/ok', 'cookie-flags'), // the trap
      finding(), // not this section's
    ];
    const score = scoreSecurity(report(findings), manifest, 'crawl');
    expect(score).toMatchObject({ applicable: 2, found: ['bug-a'], missed: ['bug-b'], recall: 0.5, trapHits: ['trap-a'], unreached: [] });
    expect(score.falsePositives.map((f) => f.route)).toEqual(['/about', '/security/ok']);
    expect(gateSecurity(score).reasons).toEqual([
      'security recall 50%, missed: bug-b',
      '2 security false positive(s), trap hits: trap-a: server-disclosure /about x; cookie-flags /security/ok x',
    ]);
  });

  it('passes at full recall with no false positive, though the finding does not gate', () => {
    const manifest = [securityBug('bug-a', '/security/open-cors', 'open-cors')];
    const score = scoreSecurity(report([securityFinding('/security/open-cors', 'open-cors')]), manifest, 'run');
    expect(gateSecurity(score)).toEqual({ pass: true, reasons: [] });
  });

  it('scores no perf finding, and a security finding or item changes nothing in the perf section', () => {
    const manifest = [perfBug, securityBug('bug-a', '/security/open-cors', 'open-cors')];
    expect(scoreSecurity(report([perfFinding]), manifest, 'crawl').falsePositives).toEqual([]);
    expect(scorePerf(report([perfFinding, securityFinding('/about', 'open-cors')]), manifest, 'crawl')).toEqual(scorePerf(report([perfFinding]), [perfBug], 'crawl'));
  });

  it.each([
    ['no match.rule', bug({ id: 'bug-a', check: 'security', match: { messageIncludes: 'x' } })],
    ['an unknown rule', securityBug('bug-a', '/a', 'open-cor')],
    ['a trap with no match.rule', { ...securityTrap('bug-a', '/a', 'open-cors'), match: {} }],
  ])('lint refuses a security item with %s', (_name, item) => {
    expect(lintManifest([item])).toEqual([`manifest item bug-a: a security item needs match.rule, one of ${SECURITY_RULE_IDS.join(', ')}`]);
  });

  it('lint refuses any security item in the held-out manifest', () => {
    expect(lintHeldOutSecurity([securityBug('bug-a', '/a', 'open-cors')])).toEqual(['held-out-vite does not score security; remove bug-a']);
    expect(lintHeldOutSecurity([bug(), perfBug])).toEqual([]);
  });
});
