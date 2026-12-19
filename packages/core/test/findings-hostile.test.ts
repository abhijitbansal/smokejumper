/**
 * A target holds what the page chose (a selector, a URL path and query), so normalising it must take time that grows with
 * its length, not with its square. Each size runs in a child process that is killed after a long deadline: linear work on
 * the largest takes well under a second and quadratic work takes minutes, so the verdict does not depend on the speed of
 * the machine.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { fingerprint, normalizeTarget } from '../src/index';

const DEADLINE_MS = 20_000;
const SOURCE = new URL('../src/findings.ts', import.meta.url).href;

/** Each part is a text and how often it is repeated. */
type Parts = ReadonlyArray<readonly [string, number]>;

const CHILD = `
const { fingerprint } = await import(${JSON.stringify(SOURCE)});
const [parts, size] = JSON.parse(process.argv[1]);
const text = parts.map(([unit, times]) => unit.repeat(times === 1 ? 1 : Math.ceil(size / unit.length))).join('');
// not a security target: that one is taken as it is, and nothing would be normalised
fingerprint('failed-requests', '/a', text);
process.stdout.write('done');
`;

function normalise(parts: Parts, size: number): { stdout: string; signal: NodeJS.Signals | null; stderr: string } {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify([parts, size])], { encoding: 'utf8', timeout: DEADLINE_MS, killSignal: 'SIGKILL' });
  return { stdout: child.stdout, signal: child.signal, stderr: child.stderr };
}

describe('a fingerprint of a hostile target', () => {
  // sizes a factor of 10 apart: quadratic work at the largest is some 10,000 times that at the smallest
  describe.each([10_000, 100_000, 1_000_000])('of about %i characters ends', (size) => {
    it.each<[string, Parts]>([
      ['a run of ? with no =', [['?', 0]]],
      ['a run of & with no =', [['&', 0]]],
      // each removal of an origin leaves another one, so a rule that repeats until nothing changes runs once per level
      ['origins nested in each other', [['http:/', 0], ['http://a', 1], ['/a', 0]]],
    ])(
      '%s',
      (_name, parts) => {
        expect(normalise(parts, size)).toEqual({ stdout: 'done', signal: null, stderr: '' });
      },
      DEADLINE_MS * 2,
    );
  });
});

describe('normalizeTarget of a long target', () => {
  const long = `GET /search/${'word-'.repeat(2_000)}`;

  it('keeps targets that differ only past the cut apart', () => {
    expect(fingerprint('failed-requests', '/a', `${long}a 404`)).not.toBe(fingerprint('failed-requests', '/a', `${long}b 404`));
  });

  it('gives one fingerprint for a long query value that differs between runs', () => {
    expect(fingerprint('failed-requests', '/a', `GET /x?t=${'1'.repeat(9_000)} 404`)).toBe(fingerprint('failed-requests', '/a', `GET /x?t=${'2'.repeat(7_000)} 404`));
  });

  it('gives the same text when it is normalised again', () => {
    for (const target of [long, `${'http://'.repeat(900)}${long}`, `/a?b=1&${'x__aB3de '.repeat(900)}`]) {
      const once = normalizeTarget(target);
      expect(normalizeTarget(once)).toBe(once);
    }
  });

  it.each([
    ['/a?b=1&c=2', '/a?b=*&c=*'],
    ['/a??b=1', '/a??b=*'],
    ['/a?x?b=1', '/a?x?b=*'],
    ['/a?b?=1', '/a?b?=*'],
    ['/a&?c=1', '/a&?c=*'],
  ])('reads the query names of %s as before', (target, expected) => {
    expect(normalizeTarget(target)).toBe(expected);
  });
});
