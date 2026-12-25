/**
 * Text a page controls must not hang or crash the scan. A synchronous pattern match cannot be interrupted by a test
 * timeout, so each row runs in a child process that is killed after a long deadline: linear work takes milliseconds and
 * backtracking takes hours, so the verdict does not depend on the speed of the machine.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { maskSecrets, redactText } from '../src/index';

const DEADLINE_MS = 20_000;
const SOURCE = new URL('../src/', import.meta.url).href;

/** `head`, then `unit` repeated `times`, then `tail`. */
interface Input {
  head: string;
  unit: string;
  times: number;
  tail: string;
}

const CHILD = `
const { redactText } = await import(${JSON.stringify(`${SOURCE}redact.ts`)});
const { findSecrets, maskCutShapes, maskSecrets } = await import(${JSON.stringify(`${SOURCE}secret-shapes.ts`)});
const { head, unit, times, tail } = JSON.parse(process.argv[1]);
const text = head + unit.repeat(times) + tail;
findSecrets(text);
maskCutShapes(text);
maskSecrets(text);
redactText(text);
process.stdout.write('done');
`;

function scan(input: Input): { stdout: string; signal: NodeJS.Signals | null; stderr: string } {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify(input)], { encoding: 'utf8', timeout: DEADLINE_MS, killSignal: 'SIGKILL' });
  return { stdout: child.stdout, signal: child.signal, stderr: child.stderr };
}

// built from parts, so no committed file holds a secret-shaped string
const PEM = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');

describe('a scan of hostile text ends', () => {
  it.each<[string, Input]>([
    ['header-line names with nothing after them, on one line', { head: `${PEM}\n`, unit: 'DEK-Info: ', times: 40, tail: '!' }],
    ['header lines with a value, one per line', { head: `${PEM}\n`, unit: 'Proc-Type: x\n', times: 60, tail: '!' }],
    ['a key header before every header-line name, on one line', { head: '', unit: `${PEM}DEK-Info: `, times: 5_000, tail: '!' }],
    ['a header line that is all spaces', { head: `${PEM}\nDEK-Info:`, unit: ' ', times: 200_000, tail: '!' }],
    ['escaped and written line breaks that lead nowhere', { head: PEM, unit: '\\\\\\\\<br x>', times: 20_000, tail: '!' }],
    ['header lines on one line with values and no body', { head: `${PEM} `, unit: 'DEK-Info: a, b ', times: 20_000, tail: '!' }],
    ['header names and spaces', { head: PEM, unit: ' Proc-Type:          ', times: 20_000, tail: '!' }],
    ['entity line breaks that lead nowhere', { head: PEM, unit: '&#10;', times: 100_000, tail: '!' }],
    ['prefixes of a cut shape with no cut after them',{ head: '', unit: 'AKIA', times: 250_000, tail: '!' }],
    ['prefixes of a cut shape with no longest length, then a cut', { head: '', unit: 'eyJ', times: 300_000, tail: '...' }],
    ['prefixes of a cut shape with a longest length, then a cut', { head: '', unit: 'github_pat_', times: 500_000, tail: '…' }],
    ['one prefix, then a run of dots with a cut at its end', { head: 'ghp_', unit: '.', times: 4_000_000, tail: '' }],
    ['a prefix before every cut mark of a long run', { head: '', unit: 'eyJ...', times: 1_000_000, tail: '' }],
  ])('%s', (_name, input) => {
    expect(scan(input)).toEqual({ stdout: 'done', signal: null, stderr: '' });
  }, DEADLINE_MS * 2);
});

describe('a very long text is searched or refused, never a crash', () => {
  // booleans below: a failed match would print the whole text
  it('a private key body of 16,000,000 characters is cut before the key, and the text says so', () => {
    const text = `${PEM}\n${'A'.repeat(16_000_000)}`;
    for (const out of [maskSecrets(text), redactText(text)]) {
      expect(out.includes('A'.repeat(64))).toBe(false);
      expect(out.endsWith('characters not shown: too long to search for secrets]')).toBe(true);
    }
  });

  // under the cap and with no secret in it: nothing is cut and nothing masked
  it('a query value of 4,000,000 characters is returned as it is', () => {
    const text = `/a?b=${'x'.repeat(4_000_000)}`;
    expect(maskSecrets(text) === text).toBe(true);
    expect(redactText(text) === text).toBe(true);
  });

  // `redactText` may refuse, whole, a text that overruns the pattern engine, and on Node 24 it does so here: it is searched
  // or refused, and never given in part
  it('a query value of 4,000,000 characters full of brackets is returned as it is or refused whole', () => {
    const text = `/a?b=${'x)'.repeat(2_000_000)}`;
    expect(maskSecrets(text) === text).toBe(true);
    const out = redactText(text);
    expect(out === text || out === '…[4000005 characters not shown: too long to search for secrets]').toBe(true);
  });

  const token = 'gh' + 'p_' + 'a1B2'.repeat(9);

  it.each([
    ['redactText', redactText],
    ['maskSecrets', maskSecrets],
  ])('%s cuts what lies beyond its cap and says so, and lets no unsearched text through', (_name, run) => {
    const long = `${'word '.repeat(1_700_000)}${token} and the end`;
    const out = run(long);
    // booleans: a failed `toContain` would print 8 MB
    expect([out.includes(token.slice(0, 5)), out.includes('and the end')]).toEqual([false, false]);
    expect(out.endsWith('characters not shown: too long to search for secrets]')).toBe(true);
    expect(run(out) === out).toBe(true);
  });

  // the searched part ends 200 characters before 8,000,000; the URL starts `offset` characters before that end. A password
  // may hold a character that ends a token (`!`), and a cut inside it would print the start of it with no `@` to show
  // that it is one
  const URL = 'https://admin:hun!ter2@db.test/';
  const BOUND = 8_000_000 - 200;
  const urlAtTheCap = (offset: number): string => `${'x '.repeat(BOUND).slice(0, BOUND - offset - 1)} ${URL} ${'tail '.repeat(100)}`;

  it.each([8, 12, 16, 19, 21, 22, 25])('redactText keeps no part of the user info of a URL that the cap cuts, %i characters into the URL', (offset) => {
    const out = redactText(urlAtTheCap(offset));
    expect([out.includes('admin'), out.includes('hun'), out.includes('ter2'), out.includes('characters not shown')]).toEqual([false, false, false, true]);
  });

  // a minified script has no whitespace: the URL that stands early in it is no reason to drop the 8 MB that follow it
  const MINIFIED = 'f(1);'.repeat(1_700_000);
  const noSpaceUrlAtTheCap = (offset: number): string => `${MINIFIED.slice(0, BOUND - offset)}${URL}${'tail;'.repeat(100)}`;

  it('redactText masks what its rules find in a text with no whitespace over the cap, and keeps the rest up to the cut', () => {
    const out = redactText(`fetch("https://ci:hunter2@api.test/a?token=abc");${MINIFIED}`);
    expect([out.startsWith('fetch("https://REDACTED@api.test/a?token=REDACTED");'), out.includes('hunter2'), out.includes('abc'), out.length > 7_900_000, out.endsWith('characters not shown: too long to search for secrets]')]).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
  });

  it.each([8, 12, 16, 19, 21, 22, 25])('redactText keeps no part of the user info of a URL that the cap cuts, %i characters into it, in a text with no whitespace', (offset) => {
    const out = redactText(noSpaceUrlAtTheCap(offset));
    expect([out.includes('admin'), out.includes('hun'), out.includes('ter2'), out.includes('characters not shown')]).toEqual([false, false, false, true]);
    // the text before the URL stays
    expect(out.length > 7_900_000).toBe(true);
  });

  it('redactText masks the user info of a URL that ends before the cap, and cuts after it (a positive control)', () => {
    const out = redactText(urlAtTheCap(60));
    expect([out.includes('https://REDACTED@db.test/'), out.includes('hun'), out.includes('characters not shown')]).toEqual([true, false, true]);
  });

  it.each([
    ['redactText', redactText],
    ['maskSecrets', maskSecrets],
  ])('%s keeps no part of a secret that the cap would cut in two', (_name, run) => {
    // the searched part ends 200 characters before 8,000,000: inside this token
    const long = `${' '.repeat(8_000_000 - 220)}${token} ${'tail '.repeat(100)}`;
    const out = run(long);
    expect([out.includes(token.slice(0, 5)), out.includes('characters not shown')]).toEqual([false, true]);
  });
});
