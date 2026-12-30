/**
 * The "What to do" sentence of one finding. An error of the browser console and a box that is too wide say in their own words or
 * details what the fix is likely to be; the sentence of their source, which must fit every one of them, tells a reader nothing.
 */
import type { Finding } from '@smokejumper/core';
import { whatToDo } from './copy';
import { cardDetails } from './copy-a11y';

export const TODO = {
  hydration: 'The browser drew something else than the server sent, so the page was drawn again. Find what differs, often a date, a random value, a check for the browser or a tag in a place HTML does not allow, and make both draw the same.',
  signedOut: 'The app asked for something that only a signed-in visitor gets, and wrote the refusal as an error. Ask for it after the sign-in, or handle the refusal.',
  missingValue: (name: string, value: string): string => `The code reads "${name}" of a value that is ${value}. Find why that value is missing on this page, or check for it first.`,
  wideTable: 'Let it scroll sideways inside a box of its own (overflow-x: auto), so that the page does not.',
  widePicture: 'Give it a maximum width of 100%, so that it shrinks with the screen.',
  wideBox: 'Let this box shrink with the screen: look for a fixed width, a side margin or an offset that pushes it out, or padding added to a width of 100%.',
} as const;

// React's numbers for a page that differs from the server's, and the words of React and Vue in development
const HYDRATION = /Minified React error #(?:418|422|423|425)\b|\bHydration (?:failed|completed but contains mismatches)|does not match server-rendered HTML/i;
const SIGNED_OUT = /\bUnauthorized\b|\b(?:status(?: code)?:? ?|HTTP |error )401\b/i;
// these are a service that was not set up for the site, not a visitor who is not signed in, whatever status comes with them
const NOT_SET_UP = /\bUnauthorized[-_ ](?:domain|origin|client|redirect[-_ ]?ur[il]|API[-_ ]?key)\b/i;
const MISSING_VALUE = /Cannot read propert(?:y|ies) of (undefined|null) \(reading '([^']{1,40})'\)/;

function consoleTodo(message: string): string | undefined {
  if (HYDRATION.test(message)) return TODO.hydration;
  const [, value, name] = MISSING_VALUE.exec(message) ?? [];
  if (value !== undefined && name !== undefined) return TODO.missingValue(name, value);
  return SIGNED_OUT.test(message) && !NOT_SET_UP.test(message) ? TODO.signedOut : undefined;
}

/** By the element that ends past the edge of the screen; none when the finding does not name one, or is of text that is cut off. */
function overflowTodo({ kind, tag }: Record<string, unknown>): string | undefined {
  if (kind !== 'page-scroll' || typeof tag !== 'string') return undefined;
  if (['table', 'pre'].includes(tag)) return TODO.wideTable;
  return ['img', 'picture', 'video', 'iframe', 'svg', 'canvas'].includes(tag) ? TODO.widePicture : TODO.wideBox;
}

/** `members` are the findings of its card, which the sentence of a contrast fault reads. */
export function todoFor(f: Finding, rule: string | undefined, members: readonly Finding[]): string {
  const own = f.source === 'console' ? consoleTodo(f.message) : f.source === 'overflow' ? overflowTodo(f.details ?? {}) : undefined;
  return own ?? whatToDo(f.source, rule, cardDetails(members, f));
}
