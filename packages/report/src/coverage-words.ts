/**
 * The words of a coverage comparison (D419): what a run checked less, or judged more softly, than the one before. The page, the
 * terminal and the Markdown take them from here, so that the three say the same thing. Everything comes out as plain text: each
 * caller escapes it in its own way. The names and values of a change are a report's text, so each is put on one line and cut here.
 */
import { lostMakesHeadline, lostSentence } from './coverage-lost';
import { COVERAGE_NAMES_MAX,type CheckedCounts, type CoverageChange, type CoverageDiff, type CoverageEffect, type CoverageKind, type SoftenedProblem, type SpecDiff, type SpecLine } from './html/extras';

export type CoverageVerdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

/** The effects in the order the data lists them: the first two are the warning. */
export const COVERAGE_EFFECTS: readonly CoverageEffect[] = ['less', 'softer', 'narrowed', 'more', 'stricter', 'neutral'];

/** The most changes the headline names. */
export const HEADLINE_CHANGES_MAX = 3;

/** A route, a spec id, a rule, a glob; a setting's value in a sentence; the text of a step or an expectation. */
const NAME_MAX = 80;
const VALUE_MAX = 40;
const TEXT_MAX = 300;

const ELLIPSIS = '…';

/** One line of at most `max` characters. */
function tidy(text: string, max = NAME_MAX): string {
  const line = text.slice(0, max * 2).replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length <= max && text.length <= max * 2 ? line : `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const was = (n: number): string => (n === 1 ? 'was' : 'were');

/** Whether the change took something away from the run (or, for `softer`, from its strictness). */
const isGone = ({ effect }: CoverageChange): boolean => effect === 'less' || effect === 'softer' || effect === 'narrowed';

/** ` of /cart`, else ` of the spec cart`, else nothing. */
function where({ route, subject }: CoverageChange, word = 'of'): string {
  if (route !== undefined && route !== '') return ` ${word} ${tidy(route)}`;
  return subject === '' ? '' : ` ${word} the spec ${tidy(subject)}`;
}

const ROUTE_CAUSE: Record<string, (n: number) => string> = {
  exclude: (n) => `${was(n)} left out by exclude`,
  'spec-gone': (n) => `${was(n)} left out because ${n === 1 ? 'its spec was' : 'their specs were'} deleted`,
  'not-chosen': (n) => `${was(n)} left out because ${n === 1 ? 'its spec was' : 'their specs were'} not chosen`,
  stopped: (n) => `${was(n)} left out because the run stopped early`,
  refused: (n) => `${was(n)} left out because the site refused ${n === 1 ? 'it' : 'them'}`,
  redirected: (n) => `${was(n)} left out because ${n === 1 ? 'it redirects as its spec expects' : 'they redirect as their specs expect'}`,
  'unread-links': (n) => `${was(n)} left out because the links of the start page could not be read`,
  'page-limit': (n) => `${was(n)} left out by the page limit of the crawl`,
  unknown: (n) => `${n === 1 ? 'is' : 'are'} no longer found by the crawl`,
  'not-run': (n) => `${n === 1 ? 'is' : 'are'} no longer checked`,
};

function routeWords(c: CoverageChange): string {
  const n = c.count;
  if (c.effect === 'narrowed') return `${plural(n, 'route')} ${was(n)} not chosen for this run`;
  if (!isGone(c) && c.effect !== 'neutral') return `${n} more ${n === 1 ? 'route' : 'routes'} ${was(n)} checked`;
  const why = c.cause === undefined ? undefined : ROUTE_CAUSE[c.cause];
  return `${plural(n, 'route')} ${why === undefined ? `${was(n)} left out` : why(n)}`;
}

function specWords(c: CoverageChange): string {
  if (c.cause === 'moved') return `the spec ${tidy(c.subject)} moved from ${tidy(c.then ?? '')} to ${tidy(c.now ?? '')}`;
  if (c.cause === 'renamed') return `the spec ${tidy(c.then ?? '')} is named ${tidy(c.now ?? '')} now`;
  const n = c.count;
  const start = `${plural(n, 'spec')} ${was(n)}`;
  if (c.effect === 'narrowed') return `${start} not chosen for this run`;
  if (c.cause === 'spec-gone') return `${start} deleted`;
  if (!isGone(c)) return `${start} added`;
  if (c.cause === 'not-chosen') return `${start} not chosen`;
  return `${start} left out${c.cause === 'exclude' ? ' by exclude' : ''}`;
}

/** A thing that is counted and is left out or added: `2 rules were turned off`. */
const counted = (noun: string, gone: string, came: string) => (c: CoverageChange): string => `${plural(c.count, noun)} ${was(c.count)} ${isGone(c) ? gone : came}`;

/** `the flow checkout`, with its route in a line of its own; null when no flow is named. */
function theFlow(c: CoverageChange, long: boolean, name = c.flow): string | null {
  if (name === undefined || name === '') return null;
  return `the flow ${tidy(name)}${long && c.route !== undefined && c.route !== '' ? ` of ${tidy(c.route)}` : ''}`;
}

function flowWords(c: CoverageChange, long: boolean): string {
  if (c.cause === 'renamed') return `${theFlow(c, long) ?? 'a flow'} is named ${tidy(c.now ?? '')} now`;
  const done =isGone(c) ? 'removed' : 'added';
  const flow = c.count === 1 ? theFlow(c, long, c.flow ?? c.names[0]) : null;
  return flow === null ? `${plural(c.count, 'flow')} ${was(c.count)} ${done}` : `${flow} was ${done}`;
}

function stepWords(c: CoverageChange, long: boolean): string {
  const flow = theFlow(c, long);
  if (flow === null) return `${plural(c.count, 'step')} ${was(c.count)} ${isGone(c) ? 'removed' : 'added'}`;
  return `${flow} ${isGone(c) ? 'lost' : 'gained'} ${plural(c.count, 'step')}`;
}

function expectWords(c: CoverageChange, long: boolean): string {
  const flow = theFlow(c, long);
  if (flow === null) return `${plural(c.count, 'expectation')} ${was(c.count)} ${isGone(c) ? 'removed' : 'added'}`;
  if (c.count !== 1) return `${flow} ${isGone(c) ? 'lost' : 'gained'} ${c.count} expectations`;
  return `${flow} ${isGone(c) ? 'lost its' : 'gained an'} expectation`;
}

const invariantWords = (c: CoverageChange): string => `${plural(c.count, 'invariant')}${where(c)} ${was(c.count)} ${isGone(c) ? 'removed' : 'added'}`;

/** A login path that is taken out is one redirect to sign in that no longer fails a run. */
function loginPathWords(c: CoverageChange): string {
  return `${plural(c.count, 'path')} ${was(c.count)} ${isGone(c) ? 'taken out of' : 'added to'} loginPaths`;
}

/** A rule of the config that silences findings is the most direct way to a pass, so it is named as what it is. */
function ignoreRuleWords(c: CoverageChange): string {
  return `${plural(c.count, 'ignore rule')} ${was(c.count)} ${isGone(c) ? 'added to' : 'removed from'} the config`;
}

/** A setting with two short values says both; a list, or a long value, is only named. */
function settingWords(change: CoverageChange): string {
  const { subject, then, now } = change;
  if (change.cause === 'tool-default') return `the default of ${tidy(subject)} changed with the tool`;
  if (subject === 'loginPaths') return loginPathWords(change);
  if (subject === 'ignore') return ignoreRuleWords(change);
  const short = (value: string | undefined): value is string => value !== undefined && value.length <= VALUE_MAX;
  const key = tidy(subject);
  return short(then) && short(now) ? `${key} went from ${tidy(then)} to ${tidy(now)}` : `the setting ${key} changed`;
}

const flagWords = (c: CoverageChange): string => `this run ${isGone(c) ? 'used' : 'did not use'} --${tidy(c.subject.replace(/^-+/, ''))}`;

/** A softer run has more ignore entries, so what took strictness away was added. */
function ignoreWords(c: CoverageChange): string {
  return `${plural(c.count, 'ignore entry', 'ignore entries')} ${was(c.count)} ${isGone(c) ? 'added' : 'removed'}${where(c, 'for')}`;
}

const BUDGET_NAME: Record<string, string> = { lcpMs: 'LCP', cls: 'CLS', transferKb: 'transfer size', requests: 'request count' };

function budgetVerb(c: CoverageChange): string {
  const { then, now } = c;
  const both = c.count === 1 && then !== undefined && now !== undefined ? ` from ${tidy(then, VALUE_MAX)} to ${tidy(now, VALUE_MAX)}` : null;
  if (isGone(c)) {
    if (both !== null) return `was raised${both}`;
    return c.count === 1 && then !== undefined ? 'was removed' : `${was(c.count)} raised or removed`;
  }
  if (both !== null) return `was lowered${both}`;
  return c.count === 1 && now !== undefined ? 'was added' : `${was(c.count)} added or lowered`;
}

function budgetWords(c: CoverageChange): string {
  const name = c.names[0];
  const one = name === undefined ? 'a budget' : `the ${BUDGET_NAME[name] ?? tidy(name)} budget`;
  return `${c.count === 1 ? one : `${c.count} budgets`}${where(c)} ${budgetVerb(c)}`;
}

function statusWords(c: CoverageChange): string {
  const spec = c.route === undefined || c.route === '' ? `the spec ${tidy(c.subject)}` : `the spec of ${tidy(c.route)}`;
  if (c.then !== undefined && c.now !== undefined) return `${spec} went from ${tidy(c.then, VALUE_MAX)} to ${tidy(c.now, VALUE_MAX)}`;
  return `${spec} is ${isGone(c) ? 'a draft' : 'approved'} now`;
}

const authWords = (c: CoverageChange): string => `the spec ${tidy(c.subject)}${where(c)} ${isGone(c) ? 'no longer signs in' : 'signs in now'}`;

const crossOriginWords = (c: CoverageChange): string =>
  `duplicate requests to other origins are ${isGone(c) ? 'no longer counted' : 'counted'}${where(c, 'for')}${isGone(c) ? '' : ' now'}`;

const WORDS: Record<CoverageKind, (c: CoverageChange, long: boolean) => string> = {
  auth: authWords,
  'cross-origin': crossOriginWords,
  route: routeWords,
  size: counted('screen size', 'left out', 'added'),
  check: counted('check', 'turned off', 'turned on'),
  rule: counted('rule', 'turned off', 'turned on'),
  spec: specWords,
  flow: flowWords,
  step: stepWords,
  expect: expectWords,
  invariant: invariantWords,
  setting: settingWords,
  flag: flagWords,
  ignore: ignoreWords,
  budget: budgetWords,
  status: statusWords,
};

/** What one change is, as the headline says it. */
export const changeWords = (change: CoverageChange): string => WORDS[change.kind](change, false);

/** A budget and a status are named by their clause. */
const UNNAMED: ReadonlySet<CoverageKind> = new Set(['budget', 'status']);
/** Texts that may hold a comma, which are parted by a semicolon. */
const TEXTS: ReadonlySet<CoverageKind> = new Set(['step', 'expect', 'invariant', 'ignore']);

function namesOf(c: CoverageChange): string {
  if (UNNAMED.has(c.kind) || c.names.length === 0) return '';
  // one flow that the clause names is not named a second time
  if (c.kind === 'flow' && c.count === 1) return '';
  const shown = c.names.slice(0, COVERAGE_NAMES_MAX).map((name) => tidy(name));
  // the count of a setting is not the number of its entries
  const more = (c.kind === 'setting' ? c.names.length : c.count) - shown.length;
  return `: ${shown.join(TEXTS.has(c.kind) ? '; ' : ', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** One change on a line of its own: the clause, with the route of a flow, and the names of what changed. */
export const changeLine = (change: CoverageChange): string => `${WORDS[change.kind](change, true)}${namesOf(change)}`;

/** `text` is `lead` and `detail`; `clauses` are the changes that `detail` names, and `more` counts the ones it does not. */
export interface CoverageHeadline {
  lead: string;
  clauses: string[];
  more: number;
  detail: string;
  text: string;
}

function leadOf(what: string, then: CoverageVerdict, now: CoverageVerdict | undefined): string {
  if (now !== 'PASS') return `This run ${what} than the earlier run.`;
  return `${then === 'PASS' ? 'Passes' : 'Passes now'}, but it ${what} than the earlier run.`;
}

/** The clauses as one sentence; a sentence that starts with a word of ours gets a capital, and one that starts with a key or a flag does not. */
function sentence(parts: readonly string[]): string {
  if (parts.length === 0) return '';
  const head = parts.slice(0, -1);
  const last = parts.at(-1) as string;
  const joined = head.length === 0 ? last : head.length === 1 ? `${head[0]} and ${last}` : `${head.join(', ')}, and ${last}`;
  return `${joined.replace(/^(?=(?:the|this|a|duplicate) )./, (c) => c.toUpperCase())}.`;
}

/** The headline of a comparison where nothing is less or softer and a problem that failed is gone all the same. */
function lostHeadline(said: string, then: CoverageVerdict, now: CoverageVerdict | undefined): CoverageHeadline {
  const lead = now === 'PASS' ? `${then === 'PASS' ? 'Passes' : 'Passes now'}, but ${said}` : said;
  return { lead, clauses: [], more: 0, detail: '', text: lead };
}

/**
 * The one warning of a comparison, or null: when there is no coverage, the runs cannot be compared (`comparable`), or nothing is
 * less or softer and no problem that failed is gone without being fixed (D423). `then` is the verdict of the earlier run, `now` of
 * this one; without `now` the sentence says nothing of a pass.
 */
export function coverageHeadline(coverage: CoverageDiff | undefined, then: CoverageVerdict, now?: CoverageVerdict): CoverageHeadline | null {
  if (coverage === undefined || !coverage.comparable) return null;
  const { less, softer } = coverage.totals;
  const lost = lostMakesHeadline(coverage) ? lostSentence(coverage) : '';
  if (less + softer === 0) return lost === '' ? null : lostHeadline(lost, then, now);
  const warned = coverage.changes.filter((c) => c.effect === 'less' || c.effect === 'softer');
  const clauses = warned.slice(0, HEADLINE_CHANGES_MAX).map(changeWords);
  const more = Math.max(less + softer, warned.length) - clauses.length;
  const what = [less > 0 ? 'checked less' : '', softer > 0 ? 'judged more softly' : ''].filter((part) => part !== '').join(' and ');
  const lead = leadOf(what, then, now);
  const changed = clauses.length === 0 ? '' : sentence(more > 0 ? [...clauses, `${more} more`] : clauses);
  const detail = [changed, lost].filter((part) => part !== '').join(' ');
  return { lead, clauses, more, detail, text: detail === '' ? lead : `${lead} ${detail}` };
}

/** The titles of the groups of changes on the page. */
const GROUP_TITLES: Record<CoverageEffect, string> = {
  less: 'Checked less',
  softer: 'Judged more softly',
  narrowed: 'Left out for this run only',
  more: 'Checked more',
  stricter: 'Judged more strictly',
  neutral: 'Also changed',
};

export interface ChangeGroup {
  effect: CoverageEffect;
  title: string;
  lines: string[];
  /** changes of this effect that the data does not list */
  more: number;
}

/** The changes under their effect, `less` first; an effect with no change has no group. */
export function changeGroups(coverage: CoverageDiff): ChangeGroup[] {
  return COVERAGE_EFFECTS.flatMap((effect) => {
    const lines = coverage.changes.filter((c) => c.effect === effect).map(changeLine);
    const more = Math.max(0, coverage.totals[effect] - lines.length);
    return lines.length === 0 && more === 0 ? [] : [{ effect, title: GROUP_TITLES[effect], lines, more }];
  });
}

const NOUNS: Record<CoverageKind, [one: string, many: string]> = {
  route: ['route', 'routes'],
  size: ['screen size', 'screen sizes'],
  check: ['check', 'checks'],
  rule: ['rule', 'rules'],
  spec: ['spec', 'specs'],
  flow: ['flow', 'flows'],
  step: ['step', 'steps'],
  expect: ['expectation', 'expectations'],
  invariant: ['invariant', 'invariants'],
  setting: ['setting', 'settings'],
  flag: ['flag', 'flags'],
  ignore: ['ignore entry', 'ignore entries'],
  budget: ['budget', 'budgets'],
  status: ['spec status', 'spec statuses'],
  auth: ['sign-in', 'sign-ins'],
  'cross-origin': ['other-origin count', 'other-origin counts'],
};

/** `3 routes, 2 steps`: what has `effect`, counted by kind, in the order it comes; `''` for nothing. */
export function shortCounts(coverage: CoverageDiff, effect: CoverageEffect): string {
  const listed = coverage.changes.filter((c) => c.effect === effect);
  const counts = new Map<CoverageKind, number>();
  // a setting is one setting, however many entries it gained
  for (const c of listed) counts.set(c.kind, (counts.get(c.kind) ?? 0) + (c.kind === 'setting' ? 1 : c.count));
  const said = [...counts].map(([kind, n]) => plural(n, ...NOUNS[kind])).join(', ');
  if (coverage.totals[effect] <= listed.length) return said;
  return said === '' ? plural(coverage.totals[effect], 'change') : `${said} and more`;
}

/** `+` and `-` of a spec, in words. */
export const SIGN_WORDS: Record<SpecLine['sign'], string> = { '+': 'Put in', '-': 'Taken out' };

const PART_WORDS: Record<SpecLine['part'], string> = {
  flow: 'flow',
  step: 'step',
  expect: 'expectation',
  invariant: 'invariant',
  ignore: 'ignore',
  budget: 'budget',
  status: 'status',
  size: 'screen width',
  url: 'address',
  auth: 'sign-in',
  crossOrigin: 'duplicate requests to other origins',
};

/** A line of a spec without its sign: `step of checkout: Click Buy`. */
export function specLineWords({ part, flow, text }: SpecLine): string {
  return `${PART_WORDS[part]}${flow === undefined || flow === '' ? '' : ` of ${tidy(flow)}`}: ${tidy(text, TEXT_MAX)}`;
}

function changedWords({ lines, more, notStored }: SpecDiff): string {
  if (more > 0) return `changed, ${lines.length + more} lines`;
  if (notStored === true || lines.length === 0) return 'changed';
  const out = lines.filter((line) => line.sign === '-').length;
  const put = lines.length - out;
  return ['changed', out > 0 ? `${plural(out, 'line')} taken out` : '', put > 0 ? `${plural(put, 'line')} put in` : ''].filter((part) => part !== '').join(', ');
}

/** Whether a spec changed and no line says how, though nothing of it was cut. */
export const isUnheld = ({ change, lines, more, notStored }: SpecDiff): boolean => change === 'changed' && lines.length + more === 0 && notStored !== true;

/** `spec cart (/cart): changed, 2 lines taken out`. */
export function specTitle(spec: SpecDiff): string {
  const what = spec.change === 'added' ? 'new' : spec.change === 'removed' ? 'deleted' : changedWords(spec);
  return `spec ${tidy(spec.id)} (${tidy(spec.route)}): ${what}`;
}

/** Which run holds no record of its specs; null when both do. A comparison with such a run is never "unchanged". */
export function specsNote({ specsRecorded: { then, now } }: CoverageDiff): string | null {
  if (then && now) return null;
  const who = !then && !now ? 'Neither run recorded its specs' : !then ? 'The earlier run did not record its specs' : 'This run did not record its specs';
  return `${who}, so a change of a spec does not show here.`;
}

const BECAUSE: Record<SoftenedProblem['because'], string> = {
  baseline: 'accepted in the baseline',
  draft: 'its spec is a draft now',
  setting: 'a setting that decides it changed',
  unknown: 'the reports do not say why',
  ignored: 'ignored now',
  exclude: 'its page was left out',
  page: 'its page was not checked',
  width: 'its screen size was not used',
  scheme: 'its colour scheme was not checked',
  check: 'its check did not run',
  rule: 'its rule was off',
  flow: 'its flow did not get as far',
  spec: 'its spec no longer asks for it',
  'spec-auth': 'its spec signs in another way now',
  auth: 'the run signed in another way',
  'http-access': 'the run used a different HTTP access',
  unchecked: 'its address was not checked',
  'not-compared': 'a list was cut, or a setting that decides it differs or was not recorded',
};

export const softenedWords = (because: SoftenedProblem['because']): string => BECAUSE[because];

/** `12 routes at 3 sizes, 3 flows, 27 steps`; a count of nothing, or one the run did not record, is left out, but never the routes. */
export function checkedWords({ routes, sizes, flows, steps }: CheckedCounts): string {
  const at = sizes === undefined || sizes === 0 ? '' : ` at ${plural(sizes, 'size')}`;
  const some = (n: number | null, noun: string): string => (n === null || n === 0 ? '' : plural(n, noun));
  return [`${plural(routes, 'route')}${at}`, some(flows, 'flow'), some(steps, 'step')].filter((part) => part !== '').join(', ');
}
