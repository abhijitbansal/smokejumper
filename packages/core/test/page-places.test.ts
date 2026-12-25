import { describe, expect, it } from 'vitest';
import { placesFileOf, steadyTexts, type PlacesRead } from '../src/page-places';

const at = (x: number, y = 10) => ({ x, y, width: 50, height: 20 });
const read = (...texts: PlacesRead['texts']): PlacesRead => ({ capped: false, screen: { x: 0, y: 0, width: 375, height: 812 }, texts });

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

  it('keeps two equal texts apart, each with its own place', () => {
    const both = read({ text: 'Buy', box: at(5) }, { text: 'Buy', box: at(200) });
    expect(steadyTexts(both, both)).toEqual(both.texts);
  });
});

it('placesFileOf names the file beside the page text', () => {
  expect(placesFileOf('snapshots/shop@375.yml')).toBe('snapshots/shop@375.places.json');
});
