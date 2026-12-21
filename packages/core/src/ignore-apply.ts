// Which findings the ignore file and the config's `ignore` suppress (D413). It runs in the report builder, once fingerprints and group keys exist.
import { matchesRouteGlobs, matchTexts, REGEX_LIMIT_MS, type IgnoreRule } from '@smokejumper/spec';
import { entryRuleText, entryText, IGNORE_FILE, MAX_IGNORE_ROUTE, MAX_IGNORE_RULE, type IgnoreEntry } from './ignore-file';
import { capText, MAX_REPORT_STRING_CHARS, redactText } from './redact';
import type { Finding, FindingSuppression } from './types';

export interface Ignoring {
  rules: readonly IgnoreRule[];
  entries: readonly IgnoreEntry[];
  /** told what matched no finding of the run: it may be out of date */
  onUnused?: (names: string[]) => void;
  /** takes the secrets the run knows out of what is said of a rule or an entry; the matching reads them as they are written */
  scrub?: (text: string) => string;
}

/** One entry or rule, ready to be asked about a finding. */
interface Candidate {
  name: string;
  suppression: FindingSuppression;
  matches: (finding: Finding) => boolean;
  /** why it may not suppress a finding it matches, or null */
  refusal: (finding: Finding) => string | null;
  /** set when the rule's regular expression ran over the time limit */
  timedOut?: boolean;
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

const OTHER_WORDS = 'the check or route it says is not that of the finding it names; ignore the finding again';

/** A text as the report holds it: redacted, and cut as a report cuts a long one. */
function asReported(text: string): string {
  const safe = redactText(text);
  return safe.length <= MAX_REPORT_STRING_CHARS ? safe : capText(safe, MAX_REPORT_STRING_CHARS);
}

/**
 * An entry is found by its key, and a person who reads the file reads its check, its rule and its route: those must be the finding's
 * too. The message is not compared: it can change from run to run. Both sides go through `entryText`, so an entry that an earlier
 * version wrote with a control character in its route still applies.
 */
function saysAnother(entry: IgnoreEntry, f: Finding): boolean {
  if (entry.check !== f.source) return true;
  if ((entry.rule === undefined ? '' : entryText(entry.rule, MAX_IGNORE_RULE)) !== entryRuleText(f.details?.ruleId)) return true;
  return entry.scope === 'page' && entryText(entry.route ?? '', MAX_IGNORE_ROUTE) !== entryText(asReported(f.route), MAX_IGNORE_ROUTE);
}

/** Why a run does not apply the entry to a finding that its key names, or null. What shows a finding as ignored asks this too. */
export function entryRefusal(entry: IgnoreEntry, f: Finding): string | null {
  return saysAnother(entry, f) ? OTHER_WORDS : neverIgnored(f, entry.scope === 'everywhere');
}

function entryCandidate(entry: IgnoreEntry): Candidate {
  return {
    name: `${IGNORE_FILE} entry ${entry.id}`,
    suppression: { pattern: entry.id, reason: entry.reason, by: 'file' },
    matches: (f) => (entry.scope === 'page' ? f.fingerprint : f.groupKey) === entry.key,
    refusal: (f) => entryRefusal(entry, f),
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

/** Whether a finding is of the check, rule and route of the rule; its text is asked apart, for all findings at once. */
function ruleAppliesTo(rule: IgnoreRule, f: Finding): boolean {
  if (f.source !== rule.check) return false;
  if (rule.rule !== undefined && f.details?.ruleId !== rule.rule) return false;
  return rule.route === undefined || matchesRouteGlobs([rule.route], f.route, pathnameOf(f.url));
}

/** The findings of `pool` that a text of the pattern matches, and whether the expression ran over the time limit. */
function findingsWithText(match: string, pool: readonly Finding[], texts: Map<Finding, string[]>): { hit: Set<Finding>; timedOut: boolean } {
  const flat = pool.flatMap((f) => (texts.get(f) ?? texts.set(f, textsOf(f)).get(f) ?? []).map((text) => ({ f, text })));
  const { hits, timedOut } = matchTexts(match, flat.map((item) => item.text));
  return { hit: new Set(flat.filter((_, i) => hits[i]).map((item) => item.f)), timedOut };
}

function ruleCandidate(rule: IgnoreRule, index: number, findings: readonly Finding[], texts: Map<Finding, string[]>): Candidate {
  const pattern = (['check', 'rule', 'route', 'match'] as const)
    .filter((key) => rule[key] !== undefined)
    .map((key) => `${key}=${rule[key]}`)
    .join(' ');
  const everywhere = rule.route === undefined;
  const applies = new Set(findings.filter((f) => ruleAppliesTo(rule, f)));
  const text = rule.match === undefined ? undefined : findingsWithText(rule.match, [...applies], texts);
  return {
    name: `config ignore[${index}] (${pattern})`,
    suppression: { pattern, reason: rule.reason, by: 'config' },
    matches: (f) => applies.has(f) && (text === undefined || text.hit.has(f)),
    refusal: (f) => {
      const refused = neverIgnored(f, everywhere);
      return refused === null || !everywhere ? refused : `${refused}: name the page with route`;
    },
    ...(text?.timedOut ? { timedOut: true } : {}),
  };
}

/** The candidate with the known secrets taken out of everything that is said of it. */
function scrubbed(candidate: Candidate, scrub: (text: string) => string): Candidate {
  const { pattern, reason, by } = candidate.suppression;
  const suppression = { pattern: scrub(pattern), ...(reason === undefined ? {} : { reason: scrub(reason) }), ...(by ? { by } : {}) };
  return { ...candidate, name: scrub(candidate.name), suppression };
}

/**
 * The findings, those the file or a rule names as `suppressed`. The file wins over the config, and a suppression of a
 * spec file, which the finding already has, wins over both. A candidate that may not ignore its finding is a warning.
 */
export function applyIgnores(findings: readonly Finding[], ignoring: Ignoring | undefined): { findings: Finding[]; warnings: string[] } {
  if (ignoring === undefined) return { findings: [...findings], warnings: [] };
  const texts = new Map<Finding, string[]>();
  const found = [...ignoring.entries.map(entryCandidate), ...ignoring.rules.map((rule, index) => ruleCandidate(rule, index, findings, texts))];
  const { scrub } = ignoring;
  const candidates = scrub ? found.map((c) => scrubbed(c, scrub)) : found;
  const used = new Set<Candidate>();
  const warnings = new Set<string>(candidates.filter((c) => c.timedOut).map((c) => `ignore: ${c.name} took more than ${REGEX_LIMIT_MS} ms on a text, so it is switched off`));
  const applied = findings.map((finding) => {
    let suppression: FindingSuppression | undefined;
    for (const candidate of candidates) {
      if (!candidate.matches(finding)) continue;
      used.add(candidate);
      const refused = candidate.refusal(finding);
      if (refused !== null) warnings.add(`ignore: ${candidate.name} was not applied: ${refused}`);
      else suppression ??= candidate.suppression;
    }
    if (suppression === undefined || finding.status === 'suppressed') return finding;
    return { ...finding, status: 'suppressed' as const, gating: false, suppression };
  });
  ignoring.onUnused?.(candidates.filter((c) => !used.has(c)).map((c) => c.name));
  return { findings: applied, warnings: capped([...warnings]) };
}
