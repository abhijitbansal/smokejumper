import type { Report } from '@smokejumper/core';
import { plainLine } from '../text';
import { siteValue } from './review-paths';

/**
 * One line of what the code checks already reported on a route: a check and its rule (D441). A line that stands for one
 * finding is that finding; a line that stands for more has the count, the rule and a second message.
 */
export interface CodeFindingLine {
  severity: string;
  source: string;
  message: string;
  /** set with `count`, when the check names a rule */
  rule?: string;
  /** how many findings the line stands for, when more than one */
  count?: number;
  /** a second message of the group, when it says another thing than `message`, or would read like it by what differs alone */
  also?: string;
  /** what differs from `message` in further messages: a reader must be able to tell whether an element is reported (D592) */
  others?: string[];
  /** how many further elements are not named: over the limit, or alike once shortened */
  unnamed?: number;
}

/** Said of the pictures of a route that the run checked in dark alone (D572): a reviewer would take them for the light page. */
export const DARK_NOTE = '- These pictures are in dark mode: the run did not check this page in light.';

type Finding = Report['findings'][number];

/** The longest code-check message the pack holds, in characters; a longer one is cut and ends with an ellipsis (D233). */
const MAX_MESSAGE_CHARACTERS = 300;
/** The details keys that name the rule of a finding, in the order they are tried. */
const RULE_KEYS = ['ruleId', 'rule', 'kind'] as const;
const RANK: Readonly<Record<Finding['severity'], number>> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** A message of a code check, cut at `MAX_MESSAGE_CHARACTERS` characters (whole characters: an emoji is never split) with `…`. */
function capMessage(message: string): string {
  const characters = [...message];
  return characters.length <= MAX_MESSAGE_CHARACTERS ? message : `${characters.slice(0, MAX_MESSAGE_CHARACTERS).join('')}…`;
}

/** A chain of selectors, or one selector, longer than this is shortened: the end of it says which element is meant. */
const LONG_CHAIN = 80;
const LONG_SELECTOR = 60;

/** `a > b > c > d` as `… > c > d` when it is long and its parts are selectors. */
const CHAIN = /(?<![\w/.-])[a-zA-Z*#.[][^\s>"]*(?: > [a-zA-Z*#.[][^\s>"]*){2,}/g;
/** A tag with classes or an id on it, at the start of a word, so that a path or an address is never taken for one. */
const SELECTOR = /(?<![\w/.-])[a-zA-Z][\w-]*(?:[.#][\w\-:()[\]=\\!]+){2,}/g;

/** The third and further classes of one selector: the first two name the element, the rest say how it looks. */
const MORE_CLASSES = /((?:\.(?:\\.|[\w-])+){2})(?:\.(?:\\.|[\w-])+)+/g;
const shortChain = (chain: string): string =>
  chain.length > LONG_CHAIN && /[.#:[]/.test(chain) && !chain.includes('//') ? `… > ${chain.split(' > ').slice(-2).join(' > ').replace(MORE_CLASSES, '$1')}` : chain;
const shortSelector = (selector: string): string => (selector.length > LONG_SELECTOR ? `${selector.slice(0, 40)}…${selector.slice(-20)}` : selector);

/** A message with its long selectors shortened. What stands in double quotes is text of the page and stays as it is. */
const shortened = (message: string): string =>
  message
    .split(/("[^"]*")/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(CHAIN, shortChain).replace(SELECTOR, shortSelector)))
    .join('');

/** The rule a finding names, or `''`. The check decides which key holds it; the pack only groups by it. */
export function ruleOf(finding: Finding): string {
  for (const key of RULE_KEYS) {
    const value = finding.details?.[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
}

/** The further messages of a group that are named, and the length of each name. */
const MAX_NAMES = 6;
const MAX_NAME_CHARACTERS = 80;

/** What a contrast message measured, at its end. It differs from element to element, and says nothing of which one is meant. */
const MEASURED = / \([\d.]+:1, needs [\d.]+:1\)$/;
/** A message without what was measured: the same on every page that has the element. */
export const unmeasured = (message: string): string => message.replace(MEASURED, '');

/** What `message` has that `first` has not: the words both share at the start are taken off, and at the end unless `toEnd`. */
function differing(message: string, first: string, toEnd: boolean): string {
  if (message === first) return '';
  let start = 0;
  while (start < message.length && message[start] === first[start]) start += 1;
  start = message.lastIndexOf(' ', start - 1) + 1;
  let end = 0;
  while (!toEnd && end < message.length - start && message.at(-1 - end) === first.at(-1 - end)) end += 1;
  const space = end === 0 ? -1 : message.indexOf(' ', message.length - end);
  const name = message.slice(start, space < 0 ? message.length : space);
  const characters = [...name];
  return characters.length <= MAX_NAME_CHARACTERS ? name : `${characters.slice(0, MAX_NAME_CHARACTERS).join('')}…`;
}

/** Two messages that share this many characters at the start say the same of two elements: the second is told by what differs. */
const SAME_WORDS = 30;
const sayAlike = (a: string, b: string): boolean => a.length > SAME_WORDS && a.slice(0, SAME_WORDS) === b.slice(0, SAME_WORDS);

function lineOf(rule: string, group: readonly Finding[]): CodeFindingLine {
  // told apart by the full messages: two can be alike only once their selectors are shortened, and are then shown as they are
  const [first, second, ...further] = [...new Set(group.map((f) => f.message))] as [string, string?, ...string[]];
  const full = unmeasured;
  const alike = second !== undefined && capMessage(shortened(full(first))) === capMessage(shortened(full(second)));
  const shown = (message: string): string => capMessage(alike ? message : shortened(message));
  const worst = group.reduce((a, b) => (RANK[b.severity] < RANK[a.severity] ? b : a));
  const line: CodeFindingLine = { severity: worst.severity, source: worst.source, message: shown(first) };
  if (group.length === 1) return line;
  if (rule !== '') line.rule = capMessage(rule);
  line.count = group.length;
  // cut at the longest length, two long messages can still read the same: it is then said once
  if (second !== undefined && shown(second) !== line.message && (alike || !sayAlike(full(first), full(second)))) line.also = shown(second);
  // an element is told apart by its full message, less what was measured on it; `unnamed` counts those no name is left for
  const said = new Set([full(first), full(line.also === undefined ? first : (second ?? first))]);
  const left = [...new Set([...(second === undefined ? [] : [second]), ...further].map(full))].filter((message) => !said.has(message));
  const isMeasured = MEASURED.test(first);
  const taken = new Set([line.message, line.also ?? ''].map((message) => differing(full(message), full(shortened(first)), isMeasured)));
  const names = [...new Set(left.map((message) => differing(shortened(full(message)), full(shortened(first)), isMeasured)))].filter((name) => name !== '' && !taken.has(name)).slice(0, MAX_NAMES);
  if (names.length > 0) line.others = names;
  if (left.length > names.length) line.unnamed = left.length - names.length;
  return line;
}

/** The findings of one route as one line per check and rule, in the order the first of each group is reported. */
export function codeFindingLines(findings: readonly Finding[]): CodeFindingLine[] {
  const groups = new Map<string, { rule: string; group: Finding[] }>();
  for (const finding of findings) {
    const rule = ruleOf(finding);
    const key = `${finding.source}\u0000${rule}`;
    const known = groups.get(key);
    if (known === undefined) groups.set(key, { rule, group: [finding] });
    else known.group.push(finding);
  }
  return [...groups.values()].map(({ rule, group }) => lineOf(rule, group));
}

/** The line of `pack.md`. Every value is text of the report: the messages and the rule are data in code quotes. */
export function renderCodeFinding(line: CodeFindingLine): string {
  const rule = line.rule === undefined ? '' : ` ${siteValue(line.rule)}`;
  const head = `  - [${plainLine(line.severity)}] ${plainLine(line.source)}${rule}:`;
  if (line.count === undefined) return `${head} ${siteValue(line.message)}`;
  const also = line.also === undefined ? '' : ` and ${siteValue(line.also)}`;
  const more = line.unnamed === undefined ? '' : `${line.unnamed} more`;
  const others = line.others === undefined ? (more === '' ? '' : `; and ${more}`) : `; also ${line.others.map(siteValue).join(', ')}${more === '' ? '' : ` and ${more}`}`;
  return `${head} ${line.count} findings, for example ${siteValue(line.message)}${also}${others}`;
}
