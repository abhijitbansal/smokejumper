import { ActionSchema, AssertionSchema, type Action, type Assertion } from './schemas';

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
  const button: Action = { kind: 'click', target: { role: 'button', name } };
  const link: Action = { kind: 'click', target: { role: 'link', name } };
  return valid([
    ...(target.suffix === 'link' ? [link, button] : [button, link]),
    { kind: 'click', target: { role: 'menuitem', name } },
    { kind: 'click', target: { role: 'tab', name } },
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

function pickOption(option: string): Action[] {
  return [
    { kind: 'check', target: { role: 'radio', name: option } },
    { kind: 'click', target: { role: 'option', name: option } },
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
  const path = unquote(raw) ?? raw;
  return path.startsWith('/') ? valid([{ kind: 'goto', path }]) : null;
}

// "Press <key>" before the click rule, so "Press Enter" is a key and "Press Place order" a click.
const STEP_RULES = [keyRule, clickRule, fillRule, selectRule, checkRule, gotoRule];

export function parseStepRule(step: string): RuleCandidate[] | null {
  const s = trimStep(step);
  if (!s) return null;
  for (const rule of STEP_RULES) {
    const actions = rule(s);
    if (actions) return actions;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------

const QUOTED_TEXT = String.raw`(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’)`;
const PATH = String.raw`(?:"(\/[^"]*)"|“(\/[^”]*)”|'(\/[^']*)'|(\/[^\s,]*))`;
const CLAUSES: ReadonlyArray<readonly [RegExp, (value: string) => Assertion]> = [
  [new RegExp(String.raw`(?:shows|displays|contains)\s+(?:the\s+text\s+)?${QUOTED_TEXT}`, 'iy'), (text) => ({ kind: 'visible', target: { text } })],
  [new RegExp(String.raw`(?:the\s+)?url\s+(?:contains|includes)\s+${PATH}`, 'iy'), (pathIncludes) => ({ kind: 'url', pathIncludes })],
  [new RegExp(String.raw`(?:goes|redirects)\s+to\s+${PATH}`, 'iy'), (pathIncludes) => ({ kind: 'url', pathIncludes })],
];
const AND = /,?\s+and\s+/iy;
// A subject that negates ("never shows", "no longer shows") would invert the check: leave it to the model.
const NEGATION = /\b(?:not|no|never|none|nothing|without|cannot|hides?|hidden|disappears?)\b|n['’]t\b/i;

function clauseAt(s: string, pos: number): { assertion: Assertion; end: number } | null {
  for (const [re, make] of CLAUSES) {
    re.lastIndex = pos;
    const m = re.exec(s);
    const value = m?.slice(1).find((g) => g !== undefined);
    if (m && value !== undefined) return { assertion: make(value), end: re.lastIndex };
  }
  return null;
}

function clausesFrom(s: string, start: number): Assertion[] | null {
  const out: Assertion[] = [];
  let pos = start;
  for (;;) {
    const clause = clauseAt(s, pos);
    if (!clause) return null;
    out.push(clause.assertion);
    pos = clause.end;
    if (pos === s.length) return out;
    AND.lastIndex = pos;
    if (!AND.exec(s)) return null;
    pos = AND.lastIndex;
  }
}

/**
 * `[subject] <clause> [and <clause>]...`, where a clause is `shows|displays|contains [the text] "<text>"`
 * (visible text), `URL contains|includes <path>` or `goes|redirects to <path>` (url path). The subject
 * is free prose ("Order confirmation page") unless it negates or ends in "URL".
 */
export function parseExpectRule(text: string): Assertion[] | null {
  const s = trimStep(text);
  if (!s || s.length > 1000) return null;
  for (let p = 0; p < s.length; p++) {
    if (p > 0) {
      if (!/\s/.test(s[p - 1] as string) || /\s/.test(s[p] as string)) continue; // clauses start at a word
      const subject = s.slice(0, p).trim();
      if (/\burl$/i.test(subject) || NEGATION.test(subject)) continue;
    }
    const assertions = clausesFrom(s, p);
    if (assertions) return assertions.every((a) => AssertionSchema.safeParse(a).success) ? assertions : null;
  }
  return null;
}
