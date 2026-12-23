/**
 * The thing a finding is about, in a few words: the element and the amount (D446). Every value of a report is input, so each is
 * checked for its type, a value that is not there leaves its words out, and the result is text that the caller escapes.
 */
import type { Finding } from '@smokejumper/core';
import { cutText } from '../escape';
import { fmtUnit } from './parts';
import { secs, whatWasAsked } from './perf-slow';

/** The most characters of the whole line. */
const THING_MAX = 80;
/** The most characters of the words before the element, such as a browser error. */
const BEFORE_MAX = 40;
/** The most characters of one covered name, and the fewest the names of a long selector's card may take. */
const NAME_MAX = 20;
const AFTER_MIN = 40;
/** The most characters of a request method. */
const METHOD_MAX = 10;

/** `before` and `after` are the amount; only `element` is cut, from the side that says less. */
interface Parts {
  before?: string;
  element: string;
  after?: string;
  keep?: 'start' | 'end';
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const textOf = (value: unknown): string => (typeof value === 'string' ? oneLine(value) : '');
const numberOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const selectorOf = (f: Finding): Parts => ({ element: textOf(f.selector), keep: 'end' });

/** The path of an address; with the host when it is not the page's own; the text itself when it is no address. */
function addressOf(address: unknown, page: string): string {
  if (typeof address !== 'string') return '';
  try {
    const url = new URL(address);
    const path = `${url.pathname}${url.search}`;
    return url.origin === new URL(page).origin ? path : `${url.host}${path}`;
  } catch {
    return oneLine(address);
  }
}

function overflowThing(f: Finding): Parts {
  const d = f.details ?? {};
  const width = numberOf(d.viewportWidth);
  const beyond = (end: unknown, start: unknown, words: string): string | undefined => {
    const [to, from] = [numberOf(end), numberOf(start)];
    const by = to === null || from === null ? 0 : Math.round(to - from);
    return width === null || by <= 0 ? undefined : `, ${by} px ${words} at ${width} px`;
  };
  const after = d.kind === 'clip' ? beyond(d.scrollWidth, d.clientWidth, 'cut off') : beyond(d.rightEdge, d.viewportWidth, 'past the edge');
  return { ...selectorOf(f), ...(after === undefined ? {} : { after }) };
}

function a11yThing(f: Finding): Parts {
  const contrast = f.details?.contrast;
  if (typeof contrast !== 'object' || contrast === null) return selectorOf(f);
  const { ratio, needed } = contrast as { ratio?: unknown; needed?: unknown };
  const [has, wants] = [numberOf(ratio), numberOf(needed)];
  if (has === null || wants === null) return selectorOf(f);
  return { ...selectorOf(f), after: `, ${fmtUnit('count', has)}:1, needs ${fmtUnit('count', wants)}:1` };
}

function brokenLinkThing(f: Finding): Parts {
  const element = addressOf(f.details?.url, f.url);
  const status = numberOf(f.details?.status);
  if (element === '') return selectorOf(f);
  return status === null ? { element, after: ' did not answer' } : { before: `${status} `, element };
}

function failedRequestThing(f: Finding): Parts {
  const element = addressOf(f.request?.url, f.url);
  const said = numberOf(f.request?.status) ?? textOf(f.request?.failure);
  if (element === '') return { element: textOf(f.message) };
  // the method is part of what failed: a GET and a POST of one address are two faults
  const before = [cutText(String(said), BEFORE_MAX), cutText(textOf(f.request?.method), METHOD_MAX)].filter((word) => word !== '').join(' ');
  return before === '' ? { element } : { before: `${before} `, element };
}

function duplicateThing(f: Finding): Parts {
  const path = addressOf(f.request?.url, f.url);
  if (path === '') return { element: textOf(f.message) };
  const count = numberOf(f.details?.count);
  const after = count === null || count < 2 ? undefined : `, sent ${count} times`;
  return { before: `${textOf(f.request?.method)} `.trimStart(), element: path, ...(after === undefined ? {} : { after }) };
}

/**
 * A page over the fail limit is loaded twice and `secondMs` holds the second time. Where `actual` is that same time, the first
 * one is only in the check's message.
 */
function loadTimes(f: Finding): string {
  const [actual, second] = [numberOf(f.details?.actual), numberOf(f.details?.secondMs)];
  if (actual === null) return '';
  if (second === null) return secs(actual);
  if (actual !== second) return `${secs(actual)}, then ${secs(second)}`;
  const said = /(\d+(?:\.\d+)? m?s), then (\d+(?:\.\d+)? m?s)/.exec(f.message);
  return said === null ? `${secs(second)} on a second load` : `${said[1]}, then ${said[2]}`;
}

function perfThing(f: Finding): Parts {
  const d = f.details ?? {};
  const actual = numberOf(d.actual);
  if (d.ruleId === 'slow-load') return { element: loadTimes(f) };
  if (d.ruleId === 'slow-request') {
    const element = oneLine(whatWasAsked(f));
    if (d.pending === true) return { element, after: ' did not finish' };
    return actual === null ? { element } : { element, after: `, ${secs(actual)}` };
  }
  const element = addressOf(d.url, f.url) || textOf(f.selector);
  const amount = actual === null || typeof d.unit !== 'string' ? '' : fmtUnit(d.unit, actual);
  if (element === '') return { element: amount };
  return amount === '' ? { element } : { element, after: `, ${amount}` };
}

/**
 * `, covers "Buy", "Total" and 3 more`: the names that fit in `room`, one at least, then how many are left. With no name the
 * count stands alone, and with neither there is nothing to say.
 */
function coversWords(d: Record<string, unknown>, room: number): string | undefined {
  const names = (Array.isArray(d.covered) ? d.covered : []).map(textOf).filter((name) => name !== '');
  const stored = numberOf(d.count);
  const all = Math.max(names.length, stored !== null && Number.isInteger(stored) ? stored : 0);
  if (all === 0) return undefined;
  if (names.length === 0) return `, covers ${all} ${all === 1 ? 'item' : 'items'}`;
  const words = (n: number): string => {
    const named = names.slice(0, n).map((name) => `"${cutText(name, NAME_MAX)}"`).join(', ');
    return `, covers ${named}${all > n ? ` and ${all - n} more` : ''}`;
  };
  let n = 1;
  while (n < names.length && [...words(n + 1)].length <= room) n++;
  return words(n);
}

/** The amount of a layout finding, by its rule: what a box covers, or how far content runs past its block. */
function layoutThing(f: Finding): Parts {
  const d = f.details ?? {};
  const element = selectorOf(f);
  const past = numberOf(d.past);
  const after = d.ruleId === 'spills'
    ? past === null || past <= 0 ? undefined : `, ${Math.round(past)} px into the next block`
    : coversWords(d, Math.max(AFTER_MIN, THING_MAX - [...element.element].length));
  return after === undefined ? element : { ...element, after };
}

/** By source; a source with no entry is named by its element, else by what the check wrote. */
const THINGS: Partial<Record<Finding['source'], (f: Finding) => Parts>> = {
  overflow: overflowThing,
  a11y: a11yThing,
  layout: layoutThing,
  'broken-links': brokenLinkThing,
  'failed-requests': failedRequestThing,
  'duplicate-requests': duplicateThing,
  perf: perfThing,
  console: (f) => ({ element: textOf(f.message) }),
  flow: (f) => ({ element: textOf(f.message) }),
  security: (f) => (textOf(f.details?.subject) === '' ? selectorOf(f) : { element: textOf(f.details?.subject) }),
  // the title says why the page could not be checked, and the route says which one
  page: () => ({ element: '' }),
};

export interface Thing {
  /** the whole line, for telling two cards apart */
  full: string;
  /** the line cut at `THING_MAX` characters; not escaped */
  shown: string;
}

/** The thing of a finding, or null when there is nothing to name beyond its title. */
export function thingOf(f: Finding): Thing | null {
  const parts = (THINGS[f.source] ?? ((other: Finding): Parts => (textOf(other.selector) === '' ? { element: textOf(other.message) } : selectorOf(other))))(f);
  const { before = '', element, after = '', keep = 'start' } = parts;
  if (element === '') return null;
  const room = THING_MAX - [...before].length - [...after].length;
  const shown = cutText(`${before}${cutText(element, room, keep)}${after}`, THING_MAX);
  return { full: `${before}${element}${after}`, shown };
}

/** `and 1 more like it`, from `details.sameKind`: how many more elements of the same kind the finding stands for. Empty for any other value. */
export function moreLikeIt(f: Finding): string {
  const more = numberOf(f.details?.sameKind);
  return more !== null && Number.isInteger(more) && more > 0 ? `and ${more} more like it` : '';
}
