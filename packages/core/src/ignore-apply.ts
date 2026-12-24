// Which findings the ignore file and the config's `ignore` suppress (D413). It runs in the report builder, once fingerprints and group keys exist.
import { matchesRouteGlobs, matchTexts, REGEX_BUDGET_MS, REGEX_LIMIT_MS, type IgnoreRule } from '@smokejumper/spec';
import { everywhereKeys, MAX_FOLDED_TEXTS, SEVERITY_RANK } from './findings';
import { isHashPage } from './hash-page';
import { entryRuleText, entryText, IGNORE_FILE, MAX_IGNORE_ROUTE, MAX_IGNORE_RULE, type IgnoreEntry } from './ignore-file';
import { capText, MAX_REPORT_STRING_CHARS, redactForIdentity, redactText } from './redact';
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
  /** of a rule: whether it covers one of the raw findings folded into a finding */
  covers?: (part: Finding) => boolean;
  /** of a rule with `match`: whether it matches a part whose check left texts out, which no `match` can cover */
  heldBack?: (part: Finding) => boolean;
  /** set when the rule's regular expression ran over a time limit: what it took too long on */
  slow?: string;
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
    matches: (f) => (entry.scope === 'page' ? f.fingerprint === entry.key : everywhereKeys(f).includes(entry.key)),
    refusal: (f) => entryRefusal(entry, f),
  };
}

/** The path of the page's address. None for a hash page: a rule for its document's path does not cover it (D452). */
const pathnameOf = (url: string): string | undefined => {
  try {
    const parsed = new URL(url);
    return isHashPage(parsed) ? undefined : parsed.pathname;
  } catch {
    return undefined;
  }
};

/**
 * The texts `match` reads: as the report shows them, and, where a path rule masks more now, as it showed them before, so that
 * a rule written for such an address still holds.
 */
function textsOf(f: Finding): string[] {
  const request = f.request ? `${f.request.method} ${f.request.url}` : undefined;
  const given = [f.selector, f.message, request].filter((text): text is string => text !== undefined);
  return given.flatMap((text) => [...new Set([redactText(text), redactForIdentity(text)])]);
}

/** Whether a finding is of the check, rule and route of the rule; its text is asked apart, for all findings at once. */
function ruleAppliesTo(rule: IgnoreRule, f: Finding): boolean {
  if (f.source !== rule.check) return false;
  if (rule.rule !== undefined && f.details?.ruleId !== rule.rule) return false;
  return rule.route === undefined || matchesRouteGlobs([rule.route], f.route, pathnameOf(f.url));
}

interface TextHits {
  hit: Set<Finding>;
  slow?: string;
}

/** The findings of `pool` that a text of the pattern matches, and what the expression took too long on, if it did. */
function findingsWithText(match: string, pool: readonly Finding[], texts: Map<Finding, string[]>): TextHits {
  const flat = pool.flatMap((f) => (texts.get(f) ?? texts.set(f, textsOf(f)).get(f) ?? []).map((text) => ({ f, text })));
  const { hits, timedOut, spent } = matchTexts(match, flat.map((item) => item.text));
  const slow = spent ? `${REGEX_BUDGET_MS} ms on all its texts together` : `${REGEX_LIMIT_MS} ms on a text`;
  return { hit: new Set(flat.filter((_, i) => hits[i]).map((item) => item.f)), ...(timedOut ? { slow } : {}) };
}

/**
 * The raw findings folded into each finding that has more than one (addresses, screen sizes, texts that differ in digits),
 * each as a finding of its own.
 */
export type Parts = ReadonlyMap<Finding, readonly Finding[]>;

/** What a rule must cover to cover a finding: each part of it that no spec file suppresses already. */
function partsOf(f: Finding, parts: Parts): readonly Finding[] {
  const all = parts.get(f) ?? [f];
  const open = all.filter((part) => part.status !== 'suppressed');
  return open.length > 0 ? open : all;
}

/** A rule with the parts of findings it applies to by check, rule and route, and what its `match` says of their texts. */
interface AskedRule {
  rule: IgnoreRule;
  applies: ReadonlySet<Finding>;
  text?: TextHits;
}

/**
 * Asks every rule's `match` about its texts, and only then what was switched off: an expression that two rules share may
 * run over its time for the second one, and then the matches of the first one go too.
 */
function askedRules(rules: readonly IgnoreRule[], findings: readonly Finding[], parts: Parts): AskedRule[] {
  const texts = new Map<Finding, string[]>();
  const all = findings.flatMap((f) => partsOf(f, parts));
  const asked = rules.map((rule): AskedRule => {
    const applies = new Set(all.filter((part) => ruleAppliesTo(rule, part)));
    return { rule, applies, ...(rule.match === undefined ? {} : { text: findingsWithText(rule.match, [...applies], texts) }) };
  });
  return asked.map((one) => {
    if (one.rule.match === undefined) return one;
    const { slow } = findingsWithText(one.rule.match, [], texts);
    return slow === undefined ? one : { ...one, text: { hit: new Set<Finding>(), slow } };
  });
}

/** A rule covers a finding only when it covers every part of it: what it does not name would otherwise go unseen. */
function ruleCandidate({ rule, applies, text }: AskedRule, index: number, parts: Parts): Candidate {
  const pattern = (['check', 'rule', 'route', 'match'] as const)
    .filter((key) => rule[key] !== undefined)
    .map((key) => `${key}=${rule[key]}`)
    .join(' ');
  const everywhere = rule.route === undefined;
  // texts that were left out cannot be read, so no `match` covers them: a part that holds more stays open
  const hasMore = (part: Finding) => part.details?.['moreTexts'] === true;
  const covers = (part: Finding) => applies.has(part) && (text === undefined || (text.hit.has(part) && !hasMore(part)));
  return {
    name: `config ignore[${index}] (${pattern})`,
    suppression: { pattern, reason: rule.reason, by: 'config' },
    matches: (f) => partsOf(f, parts).every(covers),
    covers,
    ...(text === undefined ? {} : { heldBack: (part: Finding) => applies.has(part) && text.hit.has(part) && hasMore(part) }),
    refusal: (f) => {
      const refused = neverIgnored(f, everywhere);
      return refused === null || !everywhere ? refused : `${refused}: name the page with route`;
    },
    ...(text?.slow !== undefined ? { slow: text.slow } : {}),
  };
}

const TOO_MANY_TEXTS = `the finding has more than ${MAX_FOLDED_TEXTS} different texts, so no match can cover it; ignore it with route alone, or with ${IGNORE_FILE}`;

/**
 * What a rule that does not cover a finding still did: it is not out of date when it covers a part of it, and when only the
 * texts that the check left out keep it from covering the whole, a warning says so.
 */
function coveredInPart(candidate: Candidate, all: readonly Finding[]): { used: boolean; warning?: string } {
  const { covers, heldBack, name } = candidate;
  if (covers === undefined) return { used: false };
  const held = heldBack !== undefined && all.some(heldBack);
  const only = held && all.every((part) => covers(part) || heldBack(part));
  return { used: held || all.some(covers), ...(only ? { warning: `ignore: ${name} was not applied: ${TOO_MANY_TEXTS}` } : {}) };
}

/** The candidate with the known secrets taken out of everything that is said of it. */
function scrubbed(candidate: Candidate, scrub: (text: string) => string): Candidate {
  const { pattern, reason, by } = candidate.suppression;
  const suppression = { pattern: scrub(pattern), ...(reason === undefined ? {} : { reason: scrub(reason) }), ...(by ? { by } : {}) };
  return { ...candidate, name: scrub(candidate.name), suppression };
}

/**
 * A finding that the rules cover only in part stays, and shows a part that none of them covers (one that gates first), so
 * the report names what is still open. It gates, and is as severe, as the open parts are. Its identity, screen sizes and
 * addresses stay those of the whole.
 */
function showingUncovered(finding: Finding, candidates: readonly Candidate[], parts: Parts): Finding {
  // a rule that may not ignore this finding covers nothing of it
  const rules = candidates.filter((c) => c.refusal(finding) === null).flatMap((c) => c.covers ?? []);
  const all = partsOf(finding, parts);
  const open = all.filter((part) => !rules.some((covers) => covers(part)));
  const gating = open.filter((p) => p.gating);
  const counted = gating.length > 0 ? gating : open;
  const part = counted[0];
  if (part === undefined || open.length === all.length) return finding;
  const severity = counted.reduce((best, p) => (SEVERITY_RANK[p.severity] < SEVERITY_RANK[best] ? p.severity : best), part.severity);
  const { selector, request, details, ...whole } = finding;
  // what is said of the whole stays: that it holds more texts than were read
  const shownDetails = details?.['moreTexts'] === true ? { ...part.details, moreTexts: true } : part.details;
  return {
    ...whole,
    severity,
    gating: gating.length > 0,
    message: part.message,
    url: part.url,
    evidence: part.evidence,
    ...(part.selector === undefined ? {} : { selector: part.selector }),
    ...(part.request === undefined ? {} : { request: part.request }),
    ...(shownDetails === undefined ? {} : { details: shownDetails }),
  };
}

/**
 * The findings, those the file or a rule names as `suppressed`. The file wins over the config, and a suppression of a
 * spec file, which the finding already has, wins over both. A candidate that may not ignore its finding is a warning.
 */
export function applyIgnores(findings: readonly Finding[], ignoring: Ignoring | undefined, parts: Parts = new Map()): { findings: Finding[]; warnings: string[] } {
  if (ignoring === undefined) return { findings: [...findings], warnings: [] };
  const found = [...ignoring.entries.map(entryCandidate), ...askedRules(ignoring.rules, findings, parts).map((asked, index) => ruleCandidate(asked, index, parts))];
  const { scrub } = ignoring;
  const candidates = scrub ? found.map((c) => scrubbed(c, scrub)) : found;
  const used = new Set<Candidate>();
  const warnings = new Set<string>(candidates.filter((c) => c.slow !== undefined).map((c) => `ignore: ${c.name} took more than ${c.slow}, so it is switched off`));
  const applied = findings.map((finding) => {
    let suppression: FindingSuppression | undefined;
    for (const candidate of candidates) {
      if (!candidate.matches(finding)) {
        // a rule that covers a part of the finding was not out of date
        const part = coveredInPart(candidate, partsOf(finding, parts));
        if (part.used) used.add(candidate);
        if (part.warning !== undefined && finding.status !== 'suppressed') warnings.add(part.warning);
        continue;
      }
      used.add(candidate);
      const refused = candidate.refusal(finding);
      if (refused !== null) warnings.add(`ignore: ${candidate.name} was not applied: ${refused}`);
      else suppression ??= candidate.suppression;
    }
    if (finding.status === 'suppressed') return finding;
    if (suppression === undefined) return showingUncovered(finding, candidates, parts);
    return { ...finding, status: 'suppressed' as const, gating: false, suppression };
  });
  // a rule that is switched off matched nothing for that reason, and its warning says so: it is not out of date
  ignoring.onUnused?.(candidates.filter((c) => !used.has(c) && c.slow === undefined).map((c) => c.name));
  return { findings: applied, warnings: capped([...warnings]) };
}
