// Which findings the ignore file and the config's `ignore` suppress (D413). It runs in the report builder, once fingerprints and group keys exist.
import { matchesRouteGlobs, matchesTextPattern, type IgnoreRule } from '@smokejumper/spec';
import { IGNORE_FILE, type IgnoreEntry } from './ignore-file';
import { redactText } from './redact';
import type { Finding, FindingSuppression } from './types';

export interface Ignoring {
  rules: readonly IgnoreRule[];
  entries: readonly IgnoreEntry[];
  /** told what matched no finding of the run: it may be out of date */
  onUnused?: (names: string[]) => void;
}

/** One entry or rule, ready to be asked about a finding. */
interface Candidate {
  name: string;
  suppression: FindingSuppression;
  /** it names no page or route, so it holds for every page of the app */
  everywhere: boolean;
  matches: (finding: Finding) => boolean;
  /** what a refusal adds for a candidate that could name a page */
  hint: string;
}

const SECRET_RULES: ReadonlySet<string> = new Set(['secret-in-url', 'secret-in-page']);
/** The most refusals a report lists; a hand-edited file can hold one for every entry. */
const MAX_IGNORE_WARNINGS = 10;

function capped(warnings: string[]): string[] {
  const more = warnings.length - MAX_IGNORE_WARNINGS;
  return more <= 0 ? warnings : [...warnings.slice(0, MAX_IGNORE_WARNINGS), `ignore: ${more} more entries or rules were not applied`];
}

/** Why a finding may not be ignored by this candidate, or null. A hand-edited file is held to this as the command is. */
export function neverIgnored(finding: Pick<Finding, 'source' | 'selector' | 'details'>, everywhere: boolean): string | null {
  if (finding.source === 'page') return 'a page that did not load cannot be ignored; leave it out with exclude';
  if (!everywhere) return null;
  const secret = finding.source === 'security' && SECRET_RULES.has(String(finding.details?.ruleId));
  const wholePage = finding.source === 'overflow' && (finding.selector === undefined || finding.selector === 'html');
  return secret || wholePage ? 'it may only be ignored on one page' : null;
}

function entryCandidate(entry: IgnoreEntry): Candidate {
  return {
    name: `${IGNORE_FILE} entry ${entry.id}`,
    suppression: { pattern: entry.id, reason: entry.reason, by: 'file' },
    everywhere: entry.scope === 'everywhere',
    matches: (f) => (entry.scope === 'page' ? f.fingerprint : f.groupKey) === entry.key,
    hint: '',
  };
}

const pathnameOf = (url: string): string | undefined => {
  try {
    return new URL(url).pathname;
  } catch {
    return undefined;
  }
};

/** The texts `match` reads, as the report shows them. */
function textsOf(f: Finding): string[] {
  const request = f.request ? `${f.request.method} ${f.request.url}` : undefined;
  return [f.selector, f.message, request].filter((text): text is string => text !== undefined).map((text) => redactText(text));
}

function ruleMatches(rule: IgnoreRule, f: Finding): boolean {
  if (f.source !== rule.check) return false;
  if (rule.rule !== undefined && f.details?.ruleId !== rule.rule) return false;
  if (rule.route !== undefined && !matchesRouteGlobs([rule.route], f.route, pathnameOf(f.url))) return false;
  const { match } = rule;
  return match === undefined || textsOf(f).some((text) => matchesTextPattern(match, text));
}

function ruleCandidate(rule: IgnoreRule, index: number): Candidate {
  const pattern = (['check', 'rule', 'route', 'match'] as const)
    .filter((key) => rule[key] !== undefined)
    .map((key) => `${key}=${rule[key]}`)
    .join(' ');
  return {
    name: `config ignore[${index}] (${pattern})`,
    suppression: { pattern, reason: rule.reason, by: 'config' },
    everywhere: rule.route === undefined,
    matches: (f) => ruleMatches(rule, f),
    hint: ': name the page with route',
  };
}

/**
 * The findings, those the file or a rule names as `suppressed`. The file wins over the config, and a suppression of a
 * spec file, which the finding already has, wins over both. A candidate that may not ignore its finding is a warning.
 */
export function applyIgnores(findings: readonly Finding[], ignoring: Ignoring | undefined): { findings: Finding[]; warnings: string[] } {
  if (ignoring === undefined) return { findings: [...findings], warnings: [] };
  const candidates = [...ignoring.entries.map(entryCandidate), ...ignoring.rules.map(ruleCandidate)];
  const used = new Set<Candidate>();
  const warnings = new Set<string>();
  const applied = findings.map((finding) => {
    let suppression: FindingSuppression | undefined;
    for (const candidate of candidates) {
      if (!candidate.matches(finding)) continue;
      used.add(candidate);
      const refused = neverIgnored(finding, candidate.everywhere);
      if (refused !== null) warnings.add(`ignore: ${candidate.name} was not applied: ${refused}${candidate.everywhere ? candidate.hint : ''}`);
      else suppression ??= candidate.suppression;
    }
    if (suppression === undefined || finding.status === 'suppressed') return finding;
    return { ...finding, status: 'suppressed' as const, gating: false, suppression };
  });
  ignoring.onUnused?.(candidates.filter((c) => !used.has(c)).map((c) => c.name));
  return { findings: applied, warnings: capped([...warnings]) };
}
