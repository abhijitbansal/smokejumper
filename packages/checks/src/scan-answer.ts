/**
 * What an in-page scan answers, read in Node: the scan runs in the page's own world, so the page can change the shape and
 * the size of the answer (D434).
 */
import { capText } from '@smokejumper/core';

/** The most characters of a selector that a finding holds: an id or a `data-testid` can be of any length. */
const MAX_SELECTOR_CHARS = 1000;

function refuse(): never {
  throw new Error('the page gave an answer of another shape');
}

export const recordOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : refuse());
export const listOf = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : refuse());
export const numberOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : refuse());
export const flagOf = (value: unknown): boolean => (typeof value === 'boolean' ? value : refuse());
export const stringOf = (value: unknown): string => (typeof value === 'string' ? value : refuse());

export function selectorOf(value: unknown): string {
  const selector = stringOf(value);
  return selector.length > MAX_SELECTOR_CHARS ? capText(selector, MAX_SELECTOR_CHARS) : selector;
}
