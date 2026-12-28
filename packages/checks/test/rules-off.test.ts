/**
 * `run.looked.rulesOff` (v0.4 design, section 4): each check says which of its rules the run leaves out, from the lists and
 * conditions it applies itself. The tests compare what a rule does with `--dev-server` on and off against what the check declares,
 * so a condition added to a rule without a declaration fails here.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { lookedOf, type CheckContext, type RequestLogEntry, type RunScope } from '@smokejumper/core';
import { DEFAULT_PERF, DEFAULT_SECURITY_RULES, DEV_SERVER_SKIPPED } from '@smokejumper/spec';
import { defaultChecks, perf, security } from '../src/index';
import { auditRequests } from '../src/perf-audits';
import { auditDocumentHeaders, DEV_SERVER_HEADER_RULES, documentFacts } from '../src/security-audits';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', 'src');
const switches = (off: string[]) => ({ rules: { ...DEFAULT_SECURITY_RULES, ...Object.fromEntries(off.map((rule) => [rule, false])) } }) as RunScope['security'];

describe('security rulesOff', () => {
  it('leaves nothing out of a run with the default rules and no dev server', () => {
    expect(security.rulesOff?.({ devServer: false, security: switches([]) })).toEqual([]);
  });

  it('names a rule that the config switches off, by its id', () => {
    expect(security.rulesOff?.({ devServer: false, security: switches(['cookie-flags', 'open-cors']) })).toEqual(['cookie-flags', 'open-cors']);
  });

  it('leaves nothing out when the run gives no switches, as a run built with none has every rule on', () => {
    expect(security.rulesOff?.({ devServer: false })).toEqual([]);
  });

  it('names the two header parts a dev server is not asked for, as a part of the rule missing-headers', () => {
    expect(security.rulesOff?.({ devServer: true, security: switches([]) })).toEqual([
      'missing-headers:content-security-policy',
      'missing-headers:strict-transport-security',
    ]);
  });

  it('names the whole rule, and no part of it, when the config switches missing-headers off and the run has a dev server', () => {
    expect(security.rulesOff?.({ devServer: true, security: switches(['missing-headers']) })).toEqual(['missing-headers']);
  });

  it('adds the dev-server parts to the rules the config switches off', () => {
    expect(security.rulesOff?.({ devServer: true, security: switches(['server-disclosure']) })).toEqual([
      'server-disclosure',
      'missing-headers:content-security-policy',
      'missing-headers:strict-transport-security',
    ]);
  });

  describe('against what the header rules do', () => {
    // a document that has no header and no meta tag, so every header rule has something to say
    const bare = { doc: documentFacts([]), https: { isHttps: true, metaCsp: false, metaReferrer: false } };
    const subjects = (devServer: boolean): string[] => auditDocumentHeaders(bare.doc, { ...bare.https, devServer }).map((issue) => issue.subject);

    it('has a dev server skip exactly the parts the check declares, and no other', () => {
      const asked = subjects(false);
      const skipped = asked.filter((subject) => !subjects(true).includes(subject));
      expect(asked).toHaveLength(5);
      expect(skipped.sort()).toEqual([...DEV_SERVER_HEADER_RULES].sort());
      expect(security.rulesOff?.({ devServer: true })).toEqual(skipped.map((subject) => `missing-headers:${subject}`).sort());
    });

    it('declares the two parts the design names: the missing CSP and the missing HSTS', () => {
      expect([...DEV_SERVER_HEADER_RULES].sort()).toEqual(['content-security-policy', 'strict-transport-security']);
    });
  });
});

describe('perf rulesOff', () => {
  it('leaves nothing out of a run without a dev server', () => {
    expect(perf.rulesOff?.({ devServer: false })).toEqual([]);
  });

  it('names the audits of a build that a dev server is not asked for', () => {
    expect(perf.rulesOff?.({ devServer: true })).toEqual(['uncompressed-text', 'no-cache-static', 'large-js', 'unused-js', 'render-blocking', 'heavy-page']);
    expect(perf.rulesOff?.({ devServer: true })).toEqual([...DEV_SERVER_SKIPPED]);
  });

  describe('against what the audits do', () => {
    const ONE_KB = 1024;
    // one script that is large, heavy, uncompressed, uncached and blocking, so each audit of a build has something to say
    const everything: RequestLogEntry[] = [
      {
        method: 'GET',
        url: 'http://app.test/big.js',
        status: 200,
        resourceType: 'script',
        phase: 'load',
        bodyBytes: 4000 * ONE_KB,
        transferBytes: 4000 * ONE_KB,
        contentType: 'application/javascript',
        renderBlocking: true,
      },
    ];
    const rules = (devServer: boolean): string[] =>
      auditRequests(everything, { origin: 'http://app.test', apiOrigins: [], devServer, thresholds: DEFAULT_PERF, longRequests: [] }).map((issue) => issue.ruleId);

    it('has a dev server skip each audit of the request log that the check declares, and no other', () => {
      const asked = rules(false);
      const skipped = asked.filter((rule) => !rules(true).includes(rule));
      expect([...new Set(skipped)].sort()).toEqual(['heavy-page', 'large-js', 'no-cache-static', 'render-blocking', 'uncompressed-text']);
      for (const rule of skipped) expect(perf.rulesOff?.({ devServer: true })).toContain(rule);
      expect(rules(true)).toEqual([]);
    });

    // the coverage audit reads the page, not the log: its condition is `devServer` in `setup`, so the test watches the call
    it.each([
      [false, 1],
      [true, 0],
    ])('with devServer %s the JS coverage that unused-js reads is started %s time(s), and unused-js is declared off exactly when it is not', async (devServer, starts) => {
      const startJSCoverage = vi.fn(async () => undefined);
      const page = { coverage: { startJSCoverage } } as unknown as Page;
      const ctx = { devServer, suppressions: [], perf: { widest: true, thresholds: DEFAULT_PERF } } as unknown as CheckContext;
      await perf.create(ctx).setup(page);
      expect(startJSCoverage).toHaveBeenCalledTimes(starts);
      expect(perf.rulesOff?.({ devServer }).includes('unused-js')).toBe(starts === 0);
    });
  });
});

describe('the other checks', () => {
  it.each(defaultChecks.filter((check) => check.id !== 'perf' && check.id !== 'security').map((check) => [check.id, check] as const))(
    '%s leaves no rule out, with or without a dev server',
    (_id, check) => {
      expect(check.rulesOff?.({ devServer: true }) ?? []).toEqual([]);
      expect(check.rulesOff?.({ devServer: false }) ?? []).toEqual([]);
    },
  );

  it('gives the checks of a default run and the union of what they leave out, as run.looked says it', () => {
    expect(lookedOf(defaultChecks, { devServer: true, security: switches(['open-cors']) })).toEqual({
      checks: ['a11y', 'broken-links', 'console', 'content', 'duplicate-requests', 'failed-requests', 'keyboard', 'layout', 'outside-links', 'overflow', 'page-basics', 'perf', 'security', 'vitals'],
      rulesOff: [
        'heavy-page',
        'large-js',
        'missing-headers:content-security-policy',
        'missing-headers:strict-transport-security',
        'no-cache-static',
        'open-cors',
        'render-blocking',
        'unused-js',
        'uncompressed-text',
      ].sort(),
    });
  });
});

/**
 * The places where a check reads `devServer`, each with what it is. A line that is not here is a new condition: a rule that a dev
 * server skips must be declared in the check's `rulesOff` (and have a differential test above), and a line that only changes
 * `gating` or hands the flag on is added here with that reason. The test fails on a line it does not know.
 */
describe('every place a check reads devServer', () => {
  const KNOWN: Record<string, string[]> = {
    // gating only: a repeated request on a dev server is advisory, and no rule is skipped
    'duplicate-requests.ts': ['details: { count: g.count, phase: g.phase, devServer: this.ctx.devServer, atMs: g.times.map((t) => t - t0) },', 'gating: !this.ctx.devServer && g.suppressedBy === undefined,'],
    // the details of a finding; gating only; the flag handed to the audits (DEV_SERVER_SKIPPED); the JS coverage of unused-js, which is in DEV_SERVER_SKIPPED
    'perf.ts': [
      'devServer: ctx.devServer,',
      'devServer: this.ctx.devServer,',
      'gating: (gatesByRule || issue.gates === true) && !ctx.devServer,',
      "if (this.ctx.perf?.widest !== true || this.ctx.devServer) return;",
      // no second load of a slow page on a dev server, where its time gates nothing: no rule is left out
      "if (this.load === null || this.ctx.devServer) return;",
      // the declaration itself
      'rulesOff: (run) => (run.devServer ? [...DEV_SERVER_SKIPPED] : []),',
    ],
    'perf-audits.ts': ['devServer: boolean;', 'const skipped: readonly PerfRuleId[] = opts.devServer ? DEV_SERVER_SKIPPED : [];'],
    // the flag handed to the header rules, which skip the parts that are `skippedOnDevServer`; the details of a finding
    'security-audits.ts': ['devServer: boolean;', 'return HEADER_RULES.filter((rule) => !(page.devServer && rule.skippedOnDevServer) && rule.isMissing(doc, page)).map((rule) => ({'],
    // the declaration itself is the `parts` line
    'security.ts': ["const parts = run.devServer && !switchedOff.includes('missing-headers') ? DEV_SERVER_HEADER_RULES.map((subject) => `missing-headers:${subject}`) : [];", 'const page = { isHttps, devServer: this.ctx.devServer };', 'const details: SecurityFindingDetails = { ruleId: issue.ruleId, subject: issue.subject, ...issue.extra, devServer: this.ctx.devServer };'],
  };

  const codeLinesWithDevServer = (file: string): string[] =>
    readFileSync(join(srcDir, file), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('devServer') && !/^(\/\/|\/\*|\*)/.test(line))
      .sort();

  it('knows each one, so a new condition has to be declared before this test passes', () => {
    const found = Object.fromEntries(
      readdirSync(srcDir)
        .filter((file) => file.endsWith('.ts'))
        .map((file) => [file, codeLinesWithDevServer(file)] as const)
        .filter(([, lines]) => lines.length > 0),
    );
    const expected = Object.fromEntries(Object.entries(KNOWN).map(([file, lines]) => [file, [...lines].sort()]));
    expect(found).toEqual(expected);
  });
});
