import { splitNth } from '@smokejumper/spec';
import { ActionSchema, AssertionSchema, type Action, type Assertion, type LocatorRole } from './schemas';

/**
 * Deterministic step and expect parsing (D33): plain steps resolve with no model call.
 *
 * parseStepRule returns ALTERNATIVE single actions in priority order; the flow executor uses the
 * first one whose target resolves to exactly one visible element, so a wrong guess costs a locator
 * probe, never a wrong click. It returns null only when no phrasing matches; a step that matches a
 * phrasing but names nothing on the page ("Fill shipping address with fixture data") still returns
 * its alternatives, and the executor falls back to the model when none resolves.
 *
 * parseExpectRule returns assertions that must ALL hold, and only when every clause of the text is
 * understood; anything it cannot check whole is left to the model.
 */
export type RuleCandidate = Action;

const KEY_NAMES: ReadonlyMap<string, string> = new Map([
  ['enter', 'Enter'],
  ['escape', 'Escape'],
  ['tab', 'Tab'],
  ['arrowdown', 'ArrowDown'],
  ['arrowup', 'ArrowUp'],
  ['arrowleft', 'ArrowLeft'],
  ['arrowright', 'ArrowRight'],
  ['space', 'Space'],
  ['backspace', 'Backspace'],
]);

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
];

/** The text inside one pair of matching quotes, or null when `s` is not exactly one quoted string. */
function unquote(s: string): string | null {
  for (const [open, close] of QUOTE_PAIRS) {
    if (s.length >= 2 && s.startsWith(open) && s.endsWith(close)) {
      const inner = s.slice(open.length, s.length - close.length);
      if (!inner.includes(close) && !inner.includes(open)) return inner;
    }
  }
  return null;
}

/** Trims, and drops one trailing period (not an ellipsis). */
function trimStep(step: string): string {
  const s = step.trim();
  return /[^.]\.$/.test(s) ? s.slice(0, -1).trimEnd() : s;
}

interface Named {
  text: string;
  quoted: boolean;
  suffix?: string;
}

/**
 * A name or field as written: a quoted string is taken verbatim; otherwise a leading "the" and a
 * trailing type word ("button", "field", ...) are dropped. Dropping only shortens the text, and
 * Playwright matches names by case-insensitive substring, so it never stops a match.
 */
function named(raw: string, suffix?: RegExp): Named | null {
  let s = raw.trim();
  const whole = unquote(s);
  if (whole !== null) return whole ? { text: whole, quoted: true } : null;
  s = s.replace(/^the\s+/i, '');
  let kind: string | undefined;
  const m = suffix?.exec(s);
  if (m && m.index > 0) {
    kind = (m[1] as string).toLowerCase();
    s = s.slice(0, m.index).trimEnd();
  }
  const inner = unquote(s);
  const text = inner ?? s;
  if (!text) return null;
  return { text, quoted: inner !== null, ...(kind ? { suffix: kind } : {}) };
}

function valid(actions: Action[]): Action[] | null {
  const ok = actions.filter((a) => ActionSchema.safeParse(a).success);
  return ok.length > 0 ? ok : null;
}

const CLICK_SUFFIX = /\s+(button|link)$/i;
const FIELD_SUFFIX = /\s+(field)$/i;
const SELECT_FIELD_SUFFIX = /\s+(dropdown|field|list|menu)$/i;
const OPTION_SUFFIX = /\s+(option|radio button|radio)$/i;
const CHECKBOX_SUFFIX = /\s+(checkbox|check box|box)$/i;
const QUOTED = String.raw`(?:"[^"]*"|“[^”]*”|'[^']*'|‘[^’]*’)`;

function keyRule(s: string): Action[] | null {
  const m = /^press\s+(?:the\s+)?(\S+)(?:\s+key)?$/i.exec(s);
  const key = m ? KEY_NAMES.get((m[1] as string).toLowerCase()) : undefined;
  return key ? [{ kind: 'press', key }] : null;
}

function clickRule(s: string): Action[] | null {
  const m = /^(?:click|press|tap)\s+(?:on\s+)?(.+)$/i.exec(s);
  const target = m ? named(m[1] as string, CLICK_SUFFIX) : null;
  if (!target) return null;
  const name = target.text;
  const click = (role: LocatorRole): Action => ({ kind: 'click', target: { role, name } });
  const [button, link] = [click('button'), click('link')];
  return valid([
    ...(target.suffix === 'link' ? [link, button] : [button, link]),
    click('menuitem'),
    click('tab'),
    click('switch'),
    click('checkbox'),
    click('radio'),
    { kind: 'click', target: { text: name } },
  ]);
}

const FILL_INTO_QUOTED = new RegExp(String.raw`^(?:type|enter)\s+(${QUOTED})\s+into\s+(.+)$`, 'i');
const FILL_INTO = /^(?:type|enter)\s+(.+)\s+into\s+(.+)$/i; // greedy value: the field is after the last "into"
const FILL_WITH_QUOTED = new RegExp(String.raw`^(?:fill|enter|type)\s+(?:in\s+)?(?:the\s+)?(${QUOTED})(?:\s+field)?\s+(?:with|as)\s+(.+)$`, 'i');
const FILL_WITH = /^(?:fill|enter|type)\s+(?:in\s+)?(.+?)\s+(?:with|as)\s+(.+)$/i; // lazy field: the value is after the first "with"/"as"

function fillRule(s: string): Action[] | null {
  let field: string | undefined;
  let value: string | undefined;
  const into = FILL_INTO_QUOTED.exec(s) ?? FILL_INTO.exec(s);
  if (into) {
    [value, field] = [into[1], into[2]];
  } else {
    const withValue = FILL_WITH_QUOTED.exec(s) ?? FILL_WITH.exec(s);
    if (withValue) [field, value] = [withValue[1], withValue[2]];
  }
  if (field === undefined || value === undefined) return null;
  const target = named(field, FIELD_SUFFIX);
  if (!target) return null;
  const raw = value.trim();
  const text = unquote(raw) ?? raw;
  const name = target.text;
  return valid([
    { kind: 'fill', target: { label: name }, value: text },
    { kind: 'fill', target: { placeholder: name }, value: text },
    { kind: 'fill', target: { role: 'textbox', name }, value: text },
    { kind: 'fill', target: { role: 'searchbox', name }, value: text },
  ]);
}

/**
 * A list of the page that has an option of exactly this text. The options of a closed list are not on screen, so the list
 * is what is looked for.
 */
function fromListWith(option: string): Action {
  return { kind: 'select', target: { css: `select:has(option:text-is("${option.replace(/["\\]/g, '\\$&')}"))` }, value: option };
}

function pickOption(option: string): Action[] {
  return [
    { kind: 'check', target: { role: 'radio', name: option } },
    { kind: 'click', target: { role: 'option', name: option } },
    fromListWith(option),
  ];
}

function selectRule(s: string): Action[] | null {
  const m = /^select\s+(.+)$/i.exec(s);
  if (!m) return null;
  const rest = (m[1] as string).trim();
  const whole = unquote(rest);
  if (whole !== null) return whole ? valid(pickOption(whole)) : null;

  const alternatives: Action[] = [];
  let quoted = false;
  const split = /^(.+)\s+(?:in|from)\s+(.+)$/i.exec(rest); // greedy option: the field is after the last "in"/"from"
  if (split) {
    const option = named(split[1] as string, OPTION_SUFFIX);
    const field = named(split[2] as string, SELECT_FIELD_SUFFIX);
    if (option && field) {
      quoted = option.quoted || field.quoted;
      alternatives.push(
        { kind: 'select', target: { label: field.text }, value: option.text },
        { kind: 'select', target: { role: 'combobox', name: field.text }, value: option.text },
      );
    }
  }
  // Without a field, or when "in"/"from" may be part of the option ("Pay in full"), try the whole text
  // as a radio or listbox option. Quotes settle the split, so a quoted step skips this.
  if (!quoted) {
    const option = named(rest, OPTION_SUFFIX);
    if (option) alternatives.push(...pickOption(option.text));
  }
  return valid(alternatives);
}

function checkRule(s: string): Action[] | null {
  const m = /^(check|tick|uncheck|untick)\s+(.+)$/i.exec(s);
  if (!m) return null;
  const kind = /^un/i.test(m[1] as string) ? 'uncheck' : 'check';
  const target = named(m[2] as string, CHECKBOX_SUFFIX);
  if (!target) return null;
  return valid([
    { kind, target: { role: 'checkbox', name: target.text } },
    { kind, target: { label: target.text } },
  ]);
}

function gotoRule(s: string): Action[] | null {
  const m = /^(?:go\s+to|open|visit|navigate\s+to)\s+(.+)$/i.exec(s);
  if (!m) return null;
  const raw = (m[1] as string).trim();
  const path = unquote(raw) ?? (/\s/.test(raw) ? null : raw); // "/cart page" is not a path
  return path?.startsWith('/') ? valid([{ kind: 'goto', path }]) : null;
}

// A second instruction in one step ("... and click Next", "... then ...", "Fill A with x and B with y")
// is the model's job: a single rule action would take the rest of the sentence as its value or name,
// and its first target could still resolve to exactly one element. Quoted text never counts.
const SECOND_INSTRUCTION =
  /(?:^|[\s,])(?:and|&)\s+(?:then\s+)?(?:click|press|tap|fill|enter|type|select|choose|check|uncheck|tick|untick|go|open|visit|navigate|submit|wait|scroll|hover)\b/i;
const SECOND_VALUE = /\s(?:with|as|into)\s.*\sand\s.*\s(?:with|as|into)\s/i;

function isCompound(s: string): boolean {
  const bare = s.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<=^|\s)'[^']*'(?=$|[\s.,])/g, '""');
  return /\bthen\b/i.test(bare) || SECOND_INSTRUCTION.test(bare) || SECOND_VALUE.test(bare);
}

// "Press <key>" before the click rule, so "Press Enter" is a key and "Press Place order" a click.
const STEP_RULES = [keyRule, clickRule, fillRule, selectRule, checkRule, gotoRule];

/** The alternatives that look for something by a name, each for the nth of that name; null when none does (a key, a path). */
function withNth(actions: RuleCandidate[], nth: number): RuleCandidate[] | null {
  const counted = actions.flatMap((action): RuleCandidate[] => {
    if (!('target' in action) || action.target === undefined || 'css' in action.target || 'testId' in action.target) return [];
    return [{ ...action, target: { ...action.target, nth } } as RuleCandidate];
  });
  return counted.length > 0 ? counted : null;
}

export function parseStepRule(step: string): RuleCandidate[] | null {
  const split = splitNth(trimStep(step));
  if (split === null || split.text === '' || isCompound(split.text)) return null;
  for (const rule of STEP_RULES) {
    const actions = rule(split.text);
    if (actions) return split.nth === undefined ? actions : withNth(actions, split.nth);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------

const QUOTED_TEXT = String.raw`(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’)`;
const PATH = String.raw`(?:"(\/[^"]*)"|“(\/[^”]*)”|'(\/[^']*)'|(\/[^\s,]*))`;
const CLAUSES: ReadonlyArray<readonly [RegExp, (value: string) => Assertion]> = [
  [new RegExp(String.raw`(?:shows|displays|contains)\s+(?:the\s+text\s+)?${QUOTED_TEXT}`, 'iy'), (text) => ({ kind: 'visible', target: { text } })],
  [new RegExp(String.raw`(?:the\s+)?url\s+(?:contains|includes)\s+${PATH}`, 'iy'), (pathIncludes) => ({ kind: 'url', pathIncludes })],
  // "goes to /cart" names where the page ends up, so the path must start with it ("URL contains" may match anywhere in it)
  [new RegExp(String.raw`(?:goes|redirects)\s+to\s+${PATH}`, 'iy'), (pathIncludes) => ({ kind: 'url', pathIncludes, anchored: true })],
];
const AND = /,?\s+and\s+/iy;
// A subject must be a plain noun phrase ("Order confirmation page", "The cart badge"). Anything that
// could carry a condition of its own (a verb, a conjunction, punctuation, a quoted value, a negation)
// makes the whole text the model's job, because the assertions would silently drop that condition.
const SUBJECT_STOP =
  /(?:^|\s)(?:and|or|but|then|if|when|after|before|is|are|was|were|be|been|has|have|had|equals?|matches?|includes?|contains?|shows?|displays?|lists?|reads?|says?|totals?|becomes?|stays?|remains?|appears?|goes|redirects?|does|do|did|should|must|will|can|could|would)(?=\s|$)/i;
const NEGATION = /\b(?:not|no|never|none|nothing|without|cannot|hides?|hidden|disappears?)\b|n['’]t\b/i;
const MAX_SUBJECT_WORDS = 8;

function plainSubject(subject: string): boolean {
  if (subject === '') return true;
  if (/[,;:!?()[\]{}"“”‘’]/.test(subject)) return false;
  if (subject.split(/\s+/).length > MAX_SUBJECT_WORDS) return false;
  return !SUBJECT_STOP.test(subject) && !NEGATION.test(subject) && !/\burl$/i.test(subject);
}

function clauseAt(s: string, pos: number): { assertion: Assertion; end: number } | null {
  for (const [re, make] of CLAUSES) {
    re.lastIndex = pos;
    const m = re.exec(s);
    const value = m?.slice(1).find((g) => g !== undefined);
    if (m && value !== undefined) return { assertion: make(value), end: re.lastIndex };
  }
  return null;
}

/** Clauses from `pos` to the end: each one after an optional plain subject, joined by "and". */
function clausesFrom(s: string, pos: number): Assertion[] | null {
  for (let p = pos; p < s.length; p++) {
    if (p > pos && (!/\s/.test(s[p - 1] as string) || /\s/.test(s[p] as string))) continue; // clauses start at a word
    const subject = s.slice(pos, p).trim();
    if (subject.split(/\s+/).length > MAX_SUBJECT_WORDS) break; // only gets longer from here
    if (!plainSubject(subject)) continue;
    const clause = clauseAt(s, p);
    if (!clause) continue;
    if (clause.end === s.length) return [clause.assertion];
    AND.lastIndex = clause.end;
    if (!AND.exec(s)) continue;
    const rest = clausesFrom(s, AND.lastIndex);
    if (rest) return [clause.assertion, ...rest];
  }
  return null;
}

/**
 * `[subject] <clause> [and [subject] <clause>]...`, where a clause is
 * `shows|displays|contains [the text] "<text>"` (visible text), `URL contains|includes <path>` or
 * `goes|redirects to <path>` (url path), and a subject is a plain noun phrase. Returns null unless
 * the whole text is covered, so an assertion list is never weaker than the sentence.
 */
export function parseExpectRule(text: string): Assertion[] | null {
  const s = trimStep(text);
  if (!s || s.length > 1000) return null;
  const assertions = clausesFrom(s, 0);
  if (!assertions) return null;
  return assertions.every((a) => AssertionSchema.safeParse(a).success) ? assertions : null;
}
