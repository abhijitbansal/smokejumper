// The root package does not depend on the workspace packages, so the one function of core that the report schema relies on
// is read by path (redact.ts imports nothing, and the CLI redacts every URL it writes with the same function, D178)
import { redactText } from '../packages/core/src/redact.ts';

/** The PLAN.md M7 target: under this many false positives per 20 pages on a real app. */
export const FALSE_POSITIVE_TARGET_PER_20_PAGES = 1;
const PAGES_PER_RATE_UNIT = 20;

/** The finding fields `eval --url` keeps: enough for a person to label each one by its fingerprint. */
export interface UrlFinding {
  fingerprint: string;
  /** Absent in a report written before D157: such a finding is its own template group. */
  groupKey?: string;
  source: string;
  severity: string;
  status: 'new' | 'baseline' | 'suppressed';
  gating: boolean;
  route: string;
  message: string;
  selector?: string;
}

/** The part of a crawl's report.json that `eval --url` reads. */
export interface UrlRunReport {
  /** The CLI's exit code. Only 0 and 1 are a complete run; 1 (a gating finding) also hides an incomplete one, so `pages[].incomplete` is read too. */
  exitCode: number;
  /** `summary.budgetExhausted` of the report: the crawl stopped on its time budget, which exit 1 hides just as it hides an incomplete page. Absent counts as false. */
  budgetExhausted?: boolean;
  findings: UrlFinding[];
  /** `skipped` is set on a pass the time budget cut off before it started; `incomplete` lists the checks that threw on the pass (PageResult). */
  pages: Array<{ route: string; url: string; viewport: number; skipped?: 'time'; incomplete?: string[] }>;
}

export interface UrlPageRow {
  route: string;
  url: string;
  /** Non-suppressed findings on the page. */
  findings: number;
}

/** The content of `eval-url.json`. */
export interface UrlEval {
  url: string;
  /** Distinct pages checked: a page that ran at three viewports is one; a page whose every pass the time budget skipped is not counted. */
  pages: number;
  /** Distinct pages whose every pass was skipped for the time budget: listed nowhere else, and left out of `pages` and the rate. */
  skippedPages: number;
  /** The crawl's exit code; anything but 0 or 1 (3, 130, -1 for a signal) means it did not complete. */
  exitCode: number;
  /** Distinct pages on which a check threw (`pages[].incomplete`): the figures do not cover what that check would have found. */
  incompletePages: number;
  /** The crawl stopped on its time budget: pages it never reached are in no count here, so the figures are not a measurement. */
  budgetExhausted: boolean;
  wallMs: number;
  pagesPerMinute: number;
  /** Distinct `groupKey`s among non-suppressed findings: one defect repeated by a template is one. */
  templateGroups: number;
  perPage: UrlPageRow[];
  /** Every finding, suppressed ones included. */
  findings: UrlFinding[];
}

/** A finding that counts: every one but a suppressed one. */
export const isLive = (f: UrlFinding): boolean => f.status !== 'suppressed';

type MeasuredFields = Pick<UrlEval, 'exitCode' | 'incompletePages' | 'budgetExhausted'>;

/** Exit codes of a crawl that ran to its end: 0 (nothing gating) and 1 (a gating finding). Every other code (2, 3, 130, -1 for a signal) is not a complete run. */
const COMPLETE_EXIT_CODES = [0, 1];
const DIED_ON_SIGNAL = -1;

/** Whether the figures of a crawl stand: it exited 0 or 1, no check threw on a page and the time budget did not run out (D226). */
export const isMeasured = (summary: MeasuredFields): boolean =>
  COMPLETE_EXIT_CODES.includes(summary.exitCode) && summary.incompletePages === 0 && summary.budgetExhausted !== true;

function exitReason(exitCode: number): string | null {
  if (COMPLETE_EXIT_CODES.includes(exitCode)) return null;
  return exitCode === DIED_ON_SIGNAL ? 'the CLI died on a signal' : `exit ${exitCode}`;
}

/** Why a crawl is not a measurement, for the console and the job summary; empty when it is one. */
export function unmeasuredReasons(summary: MeasuredFields): string[] {
  return [
    exitReason(summary.exitCode),
    summary.incompletePages > 0 ? `a check threw on ${summary.incompletePages} page(s)` : null,
    summary.budgetExhausted === true ? 'the time budget ran out' : null,
  ].filter((reason) => reason !== null);
}

export function summarizeUrlRun(url: string, report: UrlRunReport, wallMs: number): UrlEval {
  const pageUrls = new Map<string, string>();
  const skippedRoutes = new Set<string>();
  const incompleteRoutes = new Set<string>();
  for (const p of report.pages) {
    if (p.skipped !== undefined) skippedRoutes.add(p.route);
    else if (!pageUrls.has(p.route)) pageUrls.set(p.route, p.url);
    if ((p.incomplete?.length ?? 0) > 0) incompleteRoutes.add(p.route);
  }
  const skippedPages = [...skippedRoutes].filter((route) => !pageUrls.has(route)).length;
  const live = report.findings.filter(isLive);
  const counts = new Map<string, number>();
  for (const f of live) counts.set(f.route, (counts.get(f.route) ?? 0) + 1);
  const routes = [...new Set([...pageUrls.keys(), ...counts.keys()])].sort();
  return {
    // written to eval-url.json and the job summary: a token in the query or fragment is a secret (D178, D229)
    url: redactText(url),
    pages: pageUrls.size,
    skippedPages,
    exitCode: report.exitCode,
    incompletePages: incompleteRoutes.size,
    budgetExhausted: report.budgetExhausted === true,
    wallMs,
    pagesPerMinute: wallMs > 0 ? pageUrls.size / (wallMs / 60_000) : 0,
    templateGroups: new Set(live.map((f) => f.groupKey ?? f.fingerprint)).size,
    perPage: routes.map((route) => ({ route, url: pageUrls.get(route) ?? '', findings: counts.get(route) ?? 0 })),
    findings: report.findings.map((f) => ({
      fingerprint: f.fingerprint,
      ...(f.groupKey !== undefined ? { groupKey: f.groupKey } : {}),
      source: f.source,
      severity: f.severity,
      status: f.status,
      gating: f.gating,
      route: f.route,
      message: f.message,
      ...(f.selector !== undefined ? { selector: f.selector } : {}),
    })),
  };
}

const REQUIRED_NUMBERS = ['pages', 'skippedPages', 'exitCode', 'incompletePages', 'wallMs', 'pagesPerMinute', 'templateGroups'] as const;
const REQUIRED_FINDING_STRINGS = ['fingerprint', 'source', 'severity', 'route', 'message'] as const;
const FINDING_STATUSES = ['new', 'baseline', 'suppressed'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function findingError(raw: unknown, index: number): string | null {
  if (!isRecord(raw)) return `findings[${index}] must be an object`;
  for (const key of REQUIRED_FINDING_STRINGS) {
    if (typeof raw[key] !== 'string') return `findings[${index}]: "${key}" must be a string`;
  }
  if (!FINDING_STATUSES.includes(raw.status as string)) return `findings[${index}]: "status" must be ${FINDING_STATUSES.join(', ')}`;
  if (typeof raw.gating !== 'boolean') return `findings[${index}]: "gating" must be a boolean`;
  return null;
}

/**
 * Validates a parsed `eval-url.json` before the job summary reads it: a malformed or older report must be an error that names the field,
 * not a TypeError. `budgetExhausted` may be absent (it reads as false, D194); `perPage` is not read by any consumer and defaults to empty.
 */
export function parseUrlEval(raw: unknown): { summary: UrlEval } | { error: string } {
  if (!isRecord(raw)) return { error: 'the report must be a JSON object' };
  if (typeof raw.url !== 'string') return { error: '"url" must be a string' };
  for (const key of REQUIRED_NUMBERS) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) return { error: `"${key}" must be a number` };
  }
  if (raw.budgetExhausted !== undefined && typeof raw.budgetExhausted !== 'boolean') return { error: '"budgetExhausted" must be a boolean' };
  if (!Array.isArray(raw.findings)) return { error: '"findings" must be a list' };
  for (const [i, f] of raw.findings.entries()) {
    const error = findingError(f, i);
    if (error !== null) return { error };
  }
  const perPage = Array.isArray(raw.perPage) ? raw.perPage : [];
  return { summary: { ...raw, budgetExhausted: raw.budgetExhausted === true, perPage } as unknown as UrlEval };
}

export type LabelValue ='real' | 'false-positive';
export interface Label {
  fingerprint: string;
  label: LabelValue;
}

const LABEL_KEYS = ['fingerprint', 'label'];

/** Validates a parsed labels file. Errors name the entry and list what is accepted. */
export function parseLabels(raw: unknown): { labels: Label[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'labels file must be a list of { fingerprint, label } objects' };
  const byFingerprint = new Map<string, LabelValue>();
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return { error: `labels entry ${i} must be an object` };
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!LABEL_KEYS.includes(key)) return { error: `labels entry ${i}: unknown key "${key}"; accepted: ${LABEL_KEYS.join(', ')}` };
    }
    const { fingerprint, label } = record;
    if (typeof fingerprint !== 'string' || fingerprint === '') return { error: `labels entry ${i}: "fingerprint" must be a non-empty string` };
    if (label !== 'real' && label !== 'false-positive') {
      return { error: `labels entry ${i}: "label" must be "real" or "false-positive" (got ${JSON.stringify(label)})` };
    }
    const earlier = byFingerprint.get(fingerprint);
    if (earlier !== undefined && earlier !== label) return { error: `labels entry ${i}: "${fingerprint}" is labelled both "${earlier}" and "${label}"` };
    byFingerprint.set(fingerprint, label);
  }
  return { labels: [...byFingerprint].map(([fingerprint, label]) => ({ fingerprint, label })) };
}

export interface LabelScore {
  falsePositives: number;
  real: number;
  /** Non-suppressed findings with no label: the rate is a lower bound while this is above 0. */
  unlabelled: number;
  /** Labelled fingerprints that match no non-suppressed finding in this run. */
  unknownLabels: string[];
  pages: number;
  /** Null when the crawl reached no page. */
  falsePositivesPer20Pages: number | null;
  /** False when the crawl did not complete (see `isMeasured`): the rate is then not a result and the target is never met. */
  measured: boolean;
  targetMet: boolean;
}

export function scoreLabels(summary: UrlEval, labels: Label[]): LabelScore {
  const labelOf = new Map(labels.map((l) => [l.fingerprint, l.label]));
  const live = summary.findings.filter(isLive);
  const liveFingerprints = new Set(live.map((f) => f.fingerprint));
  const falsePositives = [...liveFingerprints].filter((fp) => labelOf.get(fp) === 'false-positive').length;
  const real = [...liveFingerprints].filter((fp) => labelOf.get(fp) === 'real').length;
  const rate = summary.pages === 0 ? null : (falsePositives / summary.pages) * PAGES_PER_RATE_UNIT;
  return {
    falsePositives,
    real,
    unlabelled: [...liveFingerprints].filter((fp) => !labelOf.has(fp)).length,
    unknownLabels: labels.map((l) => l.fingerprint).filter((fp) => !liveFingerprints.has(fp)),
    pages: summary.pages,
    falsePositivesPer20Pages: rate,
    measured: isMeasured(summary),
    targetMet: isMeasured(summary) && rate !== null && rate < FALSE_POSITIVE_TARGET_PER_20_PAGES,
  };
}

export interface EvalArgs {
  url?: string;
  labels?: string;
}

const FLAGS = ['--url', '--labels'];

/** The eval's own flags. Unknown flags and stray arguments are errors that list the accepted ones. */
export function parseEvalArgs(argv: string[]): EvalArgs | { error: string } {
  const out: EvalArgs = {};
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith('--')) return { error: `unexpected argument "${arg}"; accepted flags: ${FLAGS.join(', ')}` };
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (!FLAGS.includes(flag)) return { error: `unknown flag "${flag}"; accepted: ${FLAGS.join(', ')}` };
    if (seen.has(flag)) return { error: `${flag} given more than once` };
    seen.add(flag);
    // a next token that starts with -- is the next flag, not this flag's value; only the = form takes such a value
    const next = argv[i + 1];
    const value = eq !== -1 ? arg.slice(eq + 1) : next === undefined || next.startsWith('--') ? undefined : argv[++i];
    if (value === undefined || value === '') return { error: `${flag} needs a value` };
    if (flag === '--url') out.url = value;
    else out.labels = value;
  }
  if (out.url !== undefined) {
    const url = parseUrl(out.url);
    // user info is checked before the scheme, and no message echoes the value: it can hold the secret, and the console and eval-url.json would carry it
    if (url !== null && (url.username !== '' || url.password !== '')) return { error: '--url must not contain a user name or password; the crawl is anonymous' };
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      // a value with an @ may hold a user name and password that did not parse as user info: leave it out of the message
      return { error: `--url must be an http(s) URL${out.url.includes('@') ? '' : ` (got "${redactText(out.url)}")`}` };
    }
  }
  if (out.labels !== undefined && out.url === undefined) return { error: '--labels needs --url' };
  return out;
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The target of `eval --url`: an empty folder, and the developer's headers and model key blanked so an exported `SMOKEJUMPER_HEADERS` never reaches the URL (D152, D167; both readers treat an empty value as unset). */
export function anonymousCrawlTarget(url: string, dir: string): { name: string; dir: string; baseURL: string; startURL: string; env: Record<string, string> } {
  return { name: redactText(url), dir, baseURL: new URL(url).origin, startURL: url, env: { SMOKEJUMPER_HEADERS: '', SMOKEJUMPER_API_KEY: '' } };
}
