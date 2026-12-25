import { describe, expect, it } from 'vitest';
import { maskedTexts, placesFileOf, steadyTexts, type PlacesRead } from '../src/page-places';

const at = (x: number, y = 10) => ({ x, y, width: 50, height: 20 });
const read = (...texts: PlacesRead['texts']): PlacesRead => ({ capped: false, unread: false, screen: { x: 0, y: 0, width: 375, height: 812 }, texts });

describe('steadyTexts: a box stays only where both reads have it', () => {
  it('keeps a text that stood still, also when it is one px off', () => {
    expect(steadyTexts(read({ text: 'Buy', box: at(5) }), read({ text: 'Buy', box: at(6) }))).toEqual([{ text: 'Buy', box: at(6) }]);
  });

  it('takes the box from a text that moved and keeps the text, so that it still counts', () => {
    expect(steadyTexts(read({ text: 'Buy', box: at(5) }), read({ text: 'Buy', box: at(5, 40) }))).toEqual([{ text: 'Buy' }]);
  });

  it('gives no box to a text that only one read has, and forgets neither', () => {
    expect(steadyTexts(read({ text: 'Slide 1', box: at(5) }), read({ text: 'Slide 2', box: at(5) }))).toEqual([{ text: 'Slide 2' }, { text: 'Slide 1' }]);
  });

  it('remembers that a text was there twice when one of the two goes away', () => {
    const [banner, footer] = [{ text: 'Free delivery', box: at(5) }, { text: 'Free delivery', box: at(5, 900) }];
    expect(steadyTexts(read(banner, footer), read(footer))).toEqual([footer, { text: 'Free delivery' }]);
  });

  it('keeps two equal texts apart, each with its own place', () => {
    const both = read({ text: 'Buy', box: at(5) }, { text: 'Buy', box: at(200) });
    expect(steadyTexts(both, both)).toEqual(both.texts);
  });
});

describe('maskedTexts', () => {
  const scrub = (text: string): string => text.replace('ghp_aB3dE5', 'HIDDEN');

  it('finds a secret that is split over pieces, and keeps the pieces that are none of it', () => {
    const texts = [{ text: 'Token', run: 1 }, { text: 'ghp_', run: 1 }, { text: 'aB3dE5', run: 1 }, { text: 'Token ghp_aB3dE5', whole: true as const, run: 1 }, { text: 'aB3dE5', run: 2 }];
    expect(maskedTexts(texts, scrub).map((t) => t.text)).toEqual(['Token', 'REDACTED', 'REDACTED', 'Token HIDDEN', 'aB3dE5']);
  });

  it('changes nothing of a line with no secret (control)', () => {
    expect(maskedTexts([{ text: 'Pro', run: 1 }, { text: 'plan', run: 1 }, { text: 'Pro plan', whole: true, run: 1 }], scrub)).toEqual([{ text: 'Pro' }, { text: 'plan' }, { text: 'Pro plan', whole: true }]);
  });
});

it('placesFileOf names the file beside the page text', () => {
  expect(placesFileOf('snapshots/shop@375.yml')).toBe('snapshots/shop@375.places.json');
});
