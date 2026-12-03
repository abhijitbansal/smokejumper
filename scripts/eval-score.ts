export type EvalMode = 'crawl' | 'run';

export interface ManifestItem {
  id: string;
  route: string;
  check: string;
  expected: 'finding' | 'no-finding';
  modes: EvalMode[];
  viewports?: number[];
  match: {
    selectorIncludes?: string;
    request?: string;
    rule?: string;
    url?: string;
    messageIncludes?: string;
  };
  needs?: 'flows' | 'model';
}

export interface EvalFinding {
  source: string;
  route: string;
  viewports: number[];
  status: 'new' | 'baseline' | 'suppressed';
  message: string;
  selector?: string;
  request?: { method: string; url: string; status?: number };
  details?: Record<string, unknown>;
  url?: string;
}

export interface ScoreOptions {
  mode: EvalMode;
  flows: boolean;
  model: boolean;
}

export interface Score {
  applicable: number;
  found: string[];
  missed: string[];
  recall: number;
  falsePositives: EvalFinding[];
  trapHits: string[];
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function matches(finding: EvalFinding, item: ManifestItem): boolean {
  if (finding.source !== item.check || finding.route !== item.route) return false;
  if (item.viewports && !finding.viewports.some((v) => item.viewports?.includes(v))) return false;
  const m = item.match;
  if (m.selectorIncludes !== undefined && !(finding.selector ?? '').includes(m.selectorIncludes)) return false;
  if (m.rule !== undefined && finding.details?.ruleId !== m.rule) return false;
  if (m.messageIncludes !== undefined && !finding.message.includes(m.messageIncludes)) return false;
  if (m.request !== undefined) {
    if (!finding.request) return false;
    if (`${finding.request.method} ${pathOf(finding.request.url)}` !== m.request) return false;
  }
  if (m.url !== undefined) {
    const haystack = [finding.request?.url, typeof finding.details?.url === 'string' ? finding.details.url : undefined, finding.url];
    if (!haystack.some((h) => h !== undefined && h.includes(m.url as string))) return false;
  }
  return true;
}

function applicable(item: ManifestItem, opts: ScoreOptions): boolean {
  if (!item.modes.includes(opts.mode)) return false;
  if (item.needs === 'flows' && !opts.flows) return false;
  if (item.needs === 'model' && !opts.model) return false;
  return true;
}

export function scoreRun(report: { findings: EvalFinding[] }, manifest: ManifestItem[], opts: ScoreOptions): Score {
  const bugs = manifest.filter((i) => i.expected === 'finding' && applicable(i, opts));
  const traps = manifest.filter((i) => i.expected === 'no-finding' && i.modes.includes(opts.mode));
  const live = report.findings.filter((f) => f.status !== 'suppressed');
  const found = bugs.filter((b) => live.some((f) => matches(f, b))).map((b) => b.id);
  const missed = bugs.filter((b) => !found.includes(b.id)).map((b) => b.id);
  const falsePositives = live.filter((f) => !bugs.some((b) => matches(f, b)));
  const trapHits = [
    ...new Set(falsePositives.flatMap((f) => traps.filter((t) => matches(f, t)).map((t) => t.id))),
  ];
  return {
    applicable: bugs.length,
    found,
    missed,
    recall: bugs.length === 0 ? 1 : found.length / bugs.length,
    falsePositives,
    trapHits,
  };
}

export function gate(score: Score): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (score.recall < 1) reasons.push(`recall ${(score.recall * 100).toFixed(0)}%, missed: ${score.missed.join(', ')}`);
  if (score.falsePositives.length > 0) {
    reasons.push(
      `${score.falsePositives.length} false positive(s)${score.trapHits.length ? `, trap hits: ${score.trapHits.join(', ')}` : ''}: ${score.falsePositives
        .map((f) => `${f.source} ${f.route} ${f.selector ?? f.message}`)
        .join('; ')}`,
    );
  }
  return { pass: reasons.length === 0, reasons };
}
