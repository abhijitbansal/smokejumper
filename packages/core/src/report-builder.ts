import type { Spec } from '@smokejumper/spec';
import { findingId, fingerprint } from './findings';
import { ReportSchema } from './report-schema';
import type { Baseline, Finding, PageResult, Report, ReportMeta, RunOutcome, Severity } from './types';

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/**
 * 1 when a finding gates, 3 when the run is incomplete (budget, skipped passes, or a check that
 * threw on a page), else 0. `buildReport` drops `incomplete` from the pages of draft specs first
 * (their findings never gate either), so a built report's pages decide this alone.
 */
export function exitCodeFor(report: Pick<Report, 'summary' | 'pages' | 'flows' | 'judgments'>): 0 | 1 | 3 {
  if (report.summary.gating > 0) return 1;
  const skipped =
    report.summary.budgetExhausted ||
    report.pages.some((p) => p.skipped !== undefined) ||
    report.pages.some((p) => (p.incomplete?.length ?? 0) > 0) ||
    report.flows.some((f) => f.status === 'skipped-budget') ||
    report.judgments.some((j) => j.verdict === 'skipped-budget');
  return skipped ? 3 : 0;
}

/** A draft spec's pages never gate, so a check that threw on one is a warning only and not `incomplete` (D140). */
function withoutDraftIncomplete(specById: Map<string, Spec>): (page: PageResult) => PageResult {
  return (page) => {
    if (page.incomplete === undefined || page.specId === undefined) return page;
    if (specById.get(page.specId)?.frontmatter.status !== 'draft') return page;
    const { incomplete: _dropped, ...rest } = page;
    return rest;
  };
}

export function buildReport(
  outcome: RunOutcome,
  meta: ReportMeta,
  opts: { baseline: Baseline | null; specs: Spec[] },
): Report {
  const specById = new Map(opts.specs.map((s) => [s.id, s]));
  const known = new Set(opts.baseline?.entries.map((e) => e.fingerprint) ?? []);
  const raws = [...outcome.findings].sort((a, b) => a.viewport - b.viewport);

  const groups = new Map<string, RunOutcome['findings']>();
  for (const raw of raws) {
    const fp = fingerprint(raw.checkId, raw.route, raw.target);
    const list = groups.get(fp);
    if (list) list.push(raw);
    else groups.set(fp, [raw]);
  }

  const findings: Finding[] = [];
  for (const [fp, group] of groups) {
    const first = group[0] as RunOutcome['findings'][number];
    const allSuppressed = group.every((r) => r.suppressedBy !== undefined);
    const status: Finding['status'] = allSuppressed ? 'suppressed' : known.has(fp) ? 'baseline' : 'new';
    const draft = group.some((r) => r.specId !== undefined && specById.get(r.specId)?.frontmatter.status === 'draft');
    const gating = status === 'new' && !draft && group.some((r) => r.gating && r.suppressedBy === undefined);
    const severity = group.reduce<Severity>(
      (best, r) => (SEVERITY_RANK[r.severity] < SEVERITY_RANK[best] ? r.severity : best),
      first.severity,
    );
    const finding: Finding = {
      id: findingId(fp),
      fingerprint: fp,
      source: first.checkId,
      severity,
      status,
      gating,
      route: first.route,
      url: first.url,
      viewports: [...new Set(group.map((r) => r.viewport))].sort((a, b) => a - b),
      message: first.message,
      evidence: first.evidence,
    };
    if (first.selector !== undefined) finding.selector = first.selector;
    if (first.request !== undefined) finding.request = first.request;
    const suppression = group.find((r) => r.suppressedBy)?.suppressedBy;
    if (suppression) finding.suppression = suppression;
    if (first.details !== undefined) finding.details = first.details;
    findings.push(finding);
  }

  findings.sort(
    (a, b) =>
      Number(b.gating) - Number(a.gating) ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.route.localeCompare(b.route) ||
      a.source.localeCompare(b.source) ||
      a.id.localeCompare(b.id),
  );

  const flows = {
    passed: outcome.flows.filter((f) => f.status === 'passed').length,
    healed: outcome.flows.filter((f) => f.status === 'healed').length,
    failed: outcome.flows.filter((f) => f.status === 'failed' || f.status === 'error').length,
    skipped: outcome.flows.filter((f) => f.status === 'skipped-budget' || f.status === 'skipped-no-model').length,
  };
  const judgments = {
    pass: outcome.judgments.filter((j) => j.verdict === 'pass').length,
    fail: outcome.judgments.filter((j) => j.verdict === 'fail').length,
    unsure: outcome.judgments.filter((j) => j.verdict === 'unsure').length,
    skipped: outcome.judgments.filter((j) => j.verdict === 'skipped-budget').length,
  };

  const report: Report = {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: meta.toolVersion },
    run: {
      id: meta.runId,
      mode: meta.mode,
      startedAt: outcome.startedAt,
      durationMs: outcome.durationMs,
      baseURL: meta.baseURL,
      devServer: meta.devServer,
      judge: meta.judge,
      ...(meta.changed ? { changed: meta.changed } : {}),
    },
    summary: {
      exitCode: 0,
      pages: outcome.pages.length,
      findings: findings.length,
      gating: findings.filter((f) => f.gating).length,
      new: findings.filter((f) => f.status === 'new').length,
      baseline: findings.filter((f) => f.status === 'baseline').length,
      suppressed: findings.filter((f) => f.status === 'suppressed').length,
      flows,
      judgments,
      modelCalls: meta.modelCalls,
      costUsd: meta.costUsd,
      budgetExhausted: outcome.budgetExhausted,
    },
    pages: outcome.pages.map(withoutDraftIncomplete(specById)),
    findings,
    flows: outcome.flows,
    judgments: outcome.judgments,
    ...(meta.impact ? { impact: meta.impact } : {}),
    newRoutes: meta.newRoutes ?? meta.impact?.newRoutes ?? [],
    ...(meta.drafts && meta.drafts.length > 0 ? { drafts: meta.drafts } : {}),
    warnings: outcome.warnings,
  };
  report.summary.exitCode = exitCodeFor(report);
  return ReportSchema.parse(report) as Report;
}
