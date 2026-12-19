import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { mergePassWarnings, STALL_WARNING_PREFIX, type PassWarning } from '../src/pass-warnings';

const page = (route: string, width: number, message: string): PassWarning => ({ route, kind: 'page', width, message });
const flows = (route: string, width: number, message: string): PassWarning => ({ route, kind: 'flows', width, message });

describe('mergePassWarnings', () => {
  it('writes one line for a message that three widths gave, widths ascending as numbers (1440 comes after 375 and 768)', () => {
    const lines = mergePassWarnings([
      page('/go', 1440, 'landed on /home instead of /go; checked where it landed'),
      page('/go', 375, 'landed on /home instead of /go; checked where it landed'),
      page('/go', 768, 'landed on /home instead of /go; checked where it landed'),
    ]);
    expect(lines).toEqual(['/go@375,768,1440: landed on /home instead of /go; checked where it landed']);
  });

  it('keeps a message that only one width gave on its own line, beside the merged one', () => {
    const lines = mergePassWarnings([
      page('/a', 375, 'same'),
      page('/a', 768, 'same'),
      page('/a', 768, 'http://x/a was still loading after 5 s; it was measured while busy'),
    ]);
    expect(lines).toEqual(['/a@375,768: same', '/a@768: http://x/a was still loading after 5 s; it was measured while busy']);
  });

  it('does not merge across routes, nor across the page pass and the flows pass of one route', () => {
    const lines = mergePassWarnings([page('/a', 1440, 'm'), page('/b', 1440, 'm'), flows('/a', 1440, 'm')]);
    expect(lines).toEqual(['/a@1440 (flows): m', '/a@1440: m', '/b@1440: m']);
  });

  it('counts a width once when a route that two URLs share gives the same message at it', () => {
    expect(mergePassWarnings([page('/p/[id]', 375, 'm'), page('/p/[id]', 375, 'm')])).toEqual(['/p/[id]@375: m']);
  });

  // the report cuts its warnings table at 20 rows: the cause of an exit code 3 is not the one to push under "N more"
  it('puts the stall warnings first, then the rest in order', () => {
    const stall = `${STALL_WARNING_PREFIX} within 20 s (the links); it was closed and its other reads were skipped`;
    expect(mergePassWarnings([page('/a', 375, 'm'), page('/z', 375, stall), page('/b', 375, 'm'), page('/y', 1440, stall)])).toEqual([
      `/y@1440: ${stall}`,
      `/z@375: ${stall}`,
      '/a@375: m',
      '/b@375: m',
    ]);
  });

  it('gives nothing for nothing', () => {
    expect(mergePassWarnings([])).toEqual([]);
  });

  const items: PassWarning[] = [
    page('/b', 1440, 'x'),
    page('/a', 375, 'y'),
    page('/a', 768, 'y'),
    flows('/a', 1440, 'z'),
    page('/c', 375, 'w'),
    page('/b', 375, 'x'),
  ];
  const expected = ['/a@1440 (flows): z', '/a@375,768: y', '/b@375,1440: x', '/c@375: w'];

  it('gives the sorted lines for a known set', () => {
    expect(mergePassWarnings(items)).toEqual(expected);
  });

  test.prop([fc.shuffledSubarray(items, { minLength: items.length, maxLength: items.length })])(
    'gives the same lines whatever order the passes finished in',
    (shuffled) => {
      expect(mergePassWarnings(shuffled)).toEqual(expected);
    },
  );
});
