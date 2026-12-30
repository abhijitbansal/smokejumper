/** What to do about an error or a box that is too wide, read from the finding itself. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { whatToDo } from '../src/html/copy';
import { cutWords } from '../src/escape';
import { cardsOf } from '../src/html/fix-cards';
import { TODO, todoFor } from '../src/html/todo';
import { groupFindings } from '../src/groups';
import { finding } from './helpers';

const said = (over: Partial<Finding>): string => todoFor(finding(over), undefined, []);
const consoleError = (message: string): string => said({ source: 'console', message, selector: undefined, details: undefined });
const GENERIC = whatToDo('console');

describe('what to do about a console error', () => {
  it.each([
    ['a minified React error', 'Uncaught exception: Minified React error #418; visit https://react.dev/errors/418?args[]=HTML&args[]= for the full message'],
    ['React in development', "Uncaught exception: Hydration failed because the server rendered HTML didn't match the client."],
    ['Vue', 'console.error: Hydration completed but contains mismatches.'],
  ])('says that the server and the browser drew two pages: %s', (_name, message) => {
    expect(consoleError(message)).toBe(TODO.hydration);
  });

  it.each([
    ['an object', 'console.error: ERROR {message: Unauthorized}'],
    ['a redirect to the sign-in', 'console.error: 401 Unauthorized redirecting to /login'],
    ['a status', 'Uncaught (in promise) Error: Request failed with status code 401'],
  ])('says that the app asked for what only a signed-in visitor gets: %s', (_name, message) => {
    expect(consoleError(message)).toBe(TODO.signedOut);
  });

  it('names the value that is not there', () => {
    expect(consoleError("Uncaught exception: Cannot read properties of undefined (reading 'price')")).toBe(TODO.missingValue('price', 'undefined'));
    expect(consoleError("Uncaught exception: Cannot read properties of null (reading 'addEventListener')")).toBe(TODO.missingValue('addEventListener', 'null'));
  });

  it.each([
    ['another React error', 'Uncaught exception: Minified React error #31; visit https://react.dev/errors/31'],
    ['a number that only holds 401', 'console.error: order 14012 has no lines'],
    ['a domain that a sign-in service was not set up for', 'console.error: Firebase: Error (auth/unauthorized-domain). Unauthorized domain.'],
    ['an origin that a service refuses', 'console.error: Unauthorized origin'],
    ['such a domain under its status', 'console.error: Request failed with status 401: Unauthorized domain'],
    ['redirect addresses in the words of a sign-in service', 'console.error: HTTP 401 Unauthorized redirect_uri_mismatch'],
    ['several domains', 'console.error: HTTP 401 Unauthorized domains'],
    ['a redirect address that a sign-in service does not know', 'console.error: Unauthorized redirect URI'],
    ['a key that a service refuses', 'console.error: HTTP 401 Unauthorized API key'],
    ['any other error', 'console.error: boom'],
  ])('keeps the sentence of every error for %s (control)', (_name, message) => {
    expect(consoleError(message)).toBe(GENERIC);
  });
});

describe('what to do about content that is too wide', () => {
  const wide = (tag: unknown, kind = 'page-scroll'): string => said({ source: 'overflow', message: 'm', details: { kind, tag } });

  it.each(['table', 'pre'])('lets a %s scroll in a box of its own', (tag) => expect(wide(tag)).toBe(TODO.wideTable));
  it.each(['img', 'video', 'iframe', 'svg', 'canvas'])('gives a %s a maximum width', (tag) => expect(wide(tag)).toBe(TODO.widePicture));
  it.each(['aside', 'div', 'ul', 'button'])('asks a %s for its width and its side margins', (tag) => expect(wide(tag)).toBe(TODO.wideBox));
  it('keeps the sentence of every kind where the element is not told, or text is cut off (control)', () => {
    for (const text of [wide(undefined), wide(7), wide('div', 'clip')]) expect(text).toBe(whatToDo('overflow'));
  });
});

describe('boxes of one kind that end at one edge', () => {
  const box = (id: string, over: Record<string, unknown> = {}, selector = `aside.${id}`): Finding =>
    finding({ id, fingerprint: id, groupKey: id, source: 'overflow', route: `/${id}`, message: `m ${id}`, selector, gating: true, details: { kind: 'page-scroll', tag: 'aside', viewportWidth: 375, rightEdge: 399, ...over } });
  const cards = (...findings: Finding[]): string[][] => cardsOf(groupFindings(findings)).map((card) => card.groups.map((g) => g.first.id));

  it('are one card', () => expect(cards(box('note'), box('tip'))).toEqual([['note', 'tip']]));
  it.each([
    ['end elsewhere', { rightEdge: 420 }],
    ['are of another kind', { tag: 'table' }],
    ['show at another width', { viewportWidth: 768 }],
    ['do not say what they are', { tag: undefined }],
  ])('stay apart when they %s', (_name, over) => expect(cards(box('note'), box('tip', over))).toHaveLength(2));
});

describe('a text cut at a word', () => {
  it('ends with a whole word', () => expect(cutWords('one two three four', 12)).toBe('one two…'));
  it('leaves a text that fits', () => expect(cutWords('one two', 7)).toBe('one two'));
  it('cuts inside a word that is longer than the room', () => expect(cutWords('abcdefghij', 5)).toBe('abcd…'));
  it('cuts inside a word that would take most of the text with it', () => expect(cutWords(`one ${'x'.repeat(40)}`, 20)).toBe(`one ${'x'.repeat(15)}…`));
  it('keeps no comma or dash before the mark', () => expect(cutWords('one two, three four', 12)).toBe('one two…'));
});
