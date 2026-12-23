import { describe, expect, it } from 'vitest';
import { isDomRead, MAX_DOM_URL_CHARS, MAX_DOM_URLS } from '../src/security-dom';

const MAX_CHARS = 1000;
const EMPTY = { html: '', truncated: false, ignoredText: '', metaCsp: false, metaUpgrades: false, metaReferrer: false, subresources: [], formActions: [], protects: false };
/** An `http:` URL of exactly `length` characters. */
const urlOf = (length: number): string => `http://x.test/${'a'.repeat(length - 'http://x.test/'.length)}`;

// the read runs in the page's own world: what comes back is checked here, and a page can return anything
describe('isDomRead', () => {
  it('accepts a read with its lists at their limits', () => {
    expect(isDomRead({ ...EMPTY, subresources: Array.from({ length: MAX_DOM_URLS }, () => urlOf(MAX_DOM_URL_CHARS)) }, MAX_CHARS)).toBe(true);
  });

  it.each(['subresources', 'formActions'])('refuses one URL of %s that is a character over the limit', (list) => {
    expect(isDomRead({ ...EMPTY, [list]: [urlOf(MAX_DOM_URL_CHARS + 1)] }, MAX_CHARS)).toBe(false);
    expect(isDomRead({ ...EMPTY, [list]: [urlOf(MAX_DOM_URL_CHARS)] }, MAX_CHARS), 'positive control: one at the limit').toBe(true);
  });

  it('refuses a list that is a character over its count', () => {
    expect(isDomRead({ ...EMPTY, subresources: Array.from({ length: MAX_DOM_URLS + 1 }, () => urlOf(20)) }, MAX_CHARS)).toBe(false);
  });
});
