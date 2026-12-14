import { DEFAULT_PERF, matchesPathGlobs, parsePerfPattern, type Suppression } from '@smokejumper/spec';
import type { CheckContext, CheckPlugin, CheckSession, PerfFindingDetails, RawFinding } from '@smokejumper/core';
import { auditRequests, type PerfIssue } from './perf-audits';

/** The first `checks.perf.ignore` entry that names the issue's rule and, when it has a glob, matches the resource path. */
function suppressionFor(issue: PerfIssue, suppressions: readonly Suppression[]): Suppression | undefined {
  return suppressions.find((s) => {
    const { rule, glob } = parsePerfPattern(s.pattern);
    if (rule !== issue.ruleId) return false;
    return glob === undefined || (issue.path !== undefined && matchesPathGlobs([glob], issue.path));
  });
}

function toFinding(issue: PerfIssue, ctx: CheckContext): RawFinding {
  const details: PerfFindingDetails = {
    ruleId: issue.ruleId,
    actual: issue.actual,
    threshold: issue.threshold,
    unit: issue.unit,
    ...(issue.url !== undefined ? { url: issue.url } : {}),
    devServer: ctx.devServer,
  };
  const finding: RawFinding = {
    checkId: 'perf',
    severity: issue.severity,
    gating: false,
    message: issue.message,
    target: issue.target,
    ...(issue.selector !== undefined ? { selector: issue.selector } : {}),
    details: { ...details },
  };
  const suppressedBy = suppressionFor(issue, ctx.suppressions);
  if (suppressedBy) finding.suppressedBy = suppressedBy;
  return finding;
}

/**
 * Advisory performance audits (never gating). This session reads the page pass's request log; with no log it reports
 * nothing and does not throw.
 */
class PerfSession implements CheckSession {
  constructor(private readonly ctx: CheckContext) {}

  async setup(): Promise<void> {}

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    const log = this.ctx.requests?.() ?? [];
    const issues = auditRequests(log, {
      origin: this.ctx.origin,
      apiOrigins: this.ctx.apiOrigins ?? [],
      devServer: this.ctx.devServer,
      thresholds: this.ctx.perf?.thresholds ?? DEFAULT_PERF,
    });
    return issues.map((issue) => toFinding(issue, this.ctx));
  }
}

export const perf: CheckPlugin = {
  id: 'perf',
  listener: false,
  create: (ctx) => new PerfSession(ctx),
};
