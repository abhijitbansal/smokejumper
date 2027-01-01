// Reads the source text of the checks, so `vitest.mutation.config.ts` leaves this file out: Stryker rewrites that text.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/**
 * The places where a check reads `devServer`, each with what it is. A line that is not here is a new condition: a rule that a dev
 * server skips must be declared in the check's `rulesOff` (and have a differential test in `rules-off.test.ts`), and a line that only changes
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
