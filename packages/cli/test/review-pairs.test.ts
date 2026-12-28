import { describe, expect, it } from 'vitest';
import type { ReviewFinding } from '@smokejumper/core';
import { mayBeOne } from '../src/commands/review-pairs';

// `--check` suggests two findings as one problem only when one fix would settle both: a wrong pair costs the reader more than a missed one.

const finding = (title: string, over: Partial<ReviewFinding> = {}): ReviewFinding => ({ route: '/a', category: 'layout', severity: 'low', confidence: 'high', title, detail: 'd', evidence: 'e', ...over });
/** Both orders, because the hint must not depend on which file came first. */
const pair = (a: ReviewFinding, b: ReviewFinding): boolean[] => [mayBeOne(a, b), mayBeOne(b, a)];

describe('mayBeOne pairs two findings that one fix would settle', () => {
  it.each<[string, ReviewFinding, ReviewFinding]>([
    ['the same fault words on the same element', finding('The footer links touch each other'), finding('Footer links touch each other on phones', { route: '/b' })],
    ['one title with more words than the other', finding('Small links in the footer'), finding('Footer links are too small to tap', { route: '/b' })],
    ['one quoted text and a word about the fault', finding('The Case Studies link goes nowhere', { detail: 'The words "Case Studies".' }), finding('Dead link in the list of resources', { detail: 'See "Case Studies".' })],
    ['one typo quoted by both', finding('Typo in the heading', { category: 'wording', evidence: '"Pricng"' }), finding('Misspelled word in the title', { category: 'wording', route: '/b', evidence: '"Pricng"' })],
    ['one element by its `at` and a word about the fault', finding('Button text is cut', { at: 'Send request' }), finding('The label of the button is cut off', { at: 'send request', route: '/b' })],
  ])('%s', (_name, a, b) => {
    expect(pair(a, b)).toEqual([true, true]);
  });
});

describe('mayBeOne leaves two findings apart that need two fixes', () => {
  it.each<[string, ReviewFinding, ReviewFinding]>([
    ['typos of two texts', finding('Typo in the heading of the page', { category: 'wording', evidence: '"Pricng"' }), finding('Typo in the heading of the page', { category: 'wording', route: '/b', evidence: '"Abuot us"' })],
    ['typos with no text quoted', finding('Typo in the first heading', { category: 'wording' }), finding('Typo in the first heading', { category: 'wording', route: '/b' })],
    ['a left edge on a phone and a right edge on a laptop', finding('Text touches the left edge of the screen', { viewport: 375 }), finding('Text touches the right edge of the screen', { viewport: 1440 })],
    ['two sides that only the details name', finding('Text touches the edge of the screen', { detail: 'At the left side.' }), finding('Text touches the edge of the screen', { detail: 'At the right side.', route: '/b' })],
    ['a wrapped footer link and a missing one', finding('A link in the footer wraps'), finding('A link in the footer is missing', { route: '/b' })],
    ['one quoted text and nothing else in common', finding('The Home link points elsewhere', { detail: '"Home"' }), finding('Home is marked as current', { detail: '"Home"' })],
    ['one quoted text and two kinds of fault', finding('The plan button is cut off', { detail: '"Buy"' }), finding('The plan button has low contrast', { detail: '"Buy"' })],
    ['one title and two quoted texts', finding('The button label is cut off', { detail: '"Buy"' }), finding('The button label is cut off', { detail: '"Rent"', route: '/b' })],
    ['two parts of the page', finding('The header links are too small'), finding('The footer links are too small')],
    ['one shared word', finding('Broken image'), finding('Broken image', { route: '/b' })],
  ])('%s', (_name, a, b) => {
    expect(pair(a, b)).toEqual([false, false]);
  });
});
