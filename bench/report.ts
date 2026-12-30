import type { CrawlEnd } from './score.ts';

/** The parts of a `report.json` this benchmark reads. */
export interface Finding {
  groupKey: string;
  source: string;
  message: string;
  status: string;
  gating: boolean;
  route: string;
  url?: string;
  selector?: string;
  target?: string;
  viewport?: number;
  viewports?: number[];
  details?: Record<string, unknown>;
  evidence?: { screenshot?: string };
}
export type AgentRow = Record<string, unknown>;
export interface Report {
  findings: Finding[];
  pages: Array<{ route?: string; incomplete?: unknown; status?: number; metrics?: { loadMs?: number } }>;
  summary?: { exitCode?: number };
  stats?: { exitCode?: number };
  review?: { findings?: AgentRow[]; ideas?: unknown; level?: string; storedAnswers?: Array<{ job?: string }> };
  analysis?: { anomalies?: AgentRow[] };
}

/**
 * The usability ideas of the AI review: no findings, judged apart (D554). The one place that knows their shape, which may
 * still change; a report that holds them in another shape stops the lay-out.
 */
export function ideasOf(report: Report): AgentRow[] {
  const ideas = report.review?.ideas ?? [];
  if (!Array.isArray(ideas) || ideas.some((idea) => typeof idea?.title !== 'string')) throw new Error('the usability ideas of a report are a list, each with a title');
  return (ideas as AgentRow[]).map(({ title, page, evidence, suggestion }) => ({ title, page, evidence, suggestion }));
}

/**
 * The findings of the AI review, each by itself (D650): those that the report joined into one line carry the kind of it as
 * `line`. A reviewer labels each and is not told that it was joined; the count puts them together again.
 */
export const aiFindingsOf = (report: Report): AgentRow[] =>
  (report.review?.findings ?? []).flatMap((row) => (Array.isArray(row.small) ? (row.small as AgentRow[]).map((small) => ({ ...small, line: row.category })) : [row]));

/** Group key to its findings, in file order. One group is one problem. */
export type Problems = Map<string, Finding[]>;

export function problemsIn(report: Report): Problems {
  const problems: Problems = new Map();
  for (const finding of report.findings) {
    if (finding.status === 'suppressed') continue;
    problems.set(finding.groupKey, [...(problems.get(finding.groupKey) ?? []), finding]);
  }
  return problems;
}

export const isMustFix = (findings: readonly Finding[]): boolean => findings.some((finding) => finding.gating);

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** What a finding is about, in the words of its check. */
export function ruleOf(finding: Finding): string {
  const { ruleId, rule, kind } = finding.details ?? {};
  return text(ruleId) ?? text(rule) ?? text(kind) ?? [...finding.message].slice(0, 40).join('');
}

const SAMPLE = 10;

/** Up to 10 pieces of advice: the first of each check, then the first of each further rule, in file order. */
export function sampleOf(problems: Problems): string[] {
  const firsts: string[] = [];
  const further: string[] = [];
  const checks = new Set<string>();
  const rules = new Set<string>();
  for (const [key, findings] of problems) {
    if (isMustFix(findings)) continue;
    const first = findings[0]!;
    const rule = `${first.source} ${ruleOf(first)}`;
    if (!checks.has(first.source)) firsts.push(key);
    else if (!rules.has(rule)) further.push(key);
    checks.add(first.source);
    rules.add(rule);
  }
  return [...firsts, ...further].slice(0, SAMPLE);
}

/** What part 1 and part 5 take from one crawl. */
export interface CrawlFacts {
  /** the problems that are labelled and counted: true when it is must fix, false for drawn advice */
  counted: Map<string, boolean>;
  end: CrawlEnd;
}

export function crawlOf(report: Report): CrawlFacts {
  const problems = problemsIn(report);
  const drawn = new Set(sampleOf(problems));
  const exitCode = report.summary?.exitCode ?? report.stats?.exitCode;
  if (exitCode === undefined) throw new Error('the report names no exit code');
  const counted = new Map([...problems].filter(([key, findings]) => isMustFix(findings) || drawn.has(key)).map(([key, findings]) => [key, isMustFix(findings)]));
  return { counted, end: { keys: [...counted].filter(([, must]) => must).map(([key]) => key), incomplete: report.pages.filter((page) => Boolean(page.incomplete) || page.status === 403 || page.status === 429).length, exitCode } };
}
