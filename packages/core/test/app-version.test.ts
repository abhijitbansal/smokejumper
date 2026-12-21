// The version of the app under test (D347): what text from the owner or from a page may become `run.app.version`.
import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { APP_VERSION_PATTERN } from '@smokejumper/spec';
import { APP_VERSION_SOURCES, appSourceLabel, cleanAppVersion, redactText } from '../src/index';

describe('cleanAppVersion', () => {
  it.each([
    ['1.4.2', '1.4.2'],
    ['v2.0.0-rc.1+build.5', 'v2.0.0-rc.1+build.5'],
    ['  2026.12.19  ', '2026.12.19'],
    ['a1b2c3d', 'a1b2c3d'],
    ['x'.repeat(64), 'x'.repeat(64)],
    ['1.0\u200b.0', '1.0.0'],
    ['1.0\u202e.0', '1.0.0'],
    ['1.0\u0085.0', '1.0.0'],
    ['1.0\u007f.0', '1.0.0'],
    ['1.0\u001b[31m', null],
  ])('cleanAppVersion(%j) is %j', (raw, expected) => {
    expect(cleanAppVersion(raw)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['x'.repeat(65)],
    ['1.0 beta'],
    ['<b>1</b>'],
    ['`1`'],
    ['@team'],
    ['-1'],
    ['1.0\n::error::x'],
    [42],
    [null],
    [undefined],
    [{ version: '1' }],
  ])('cleanAppVersion(%j) is null', (raw) => {
    expect(cleanAppVersion(raw)).toBeNull();
  });

  it('drops a value that has the shape of a secret', () => {
    const token = ['ghp', 'A'.repeat(36)].join('_'); // built from parts (D283)
    expect(redactText(token)).not.toBe(token); // positive control: the shape is known
    expect(APP_VERSION_PATTERN.test(token)).toBe(true); // positive control: only the shape test drops it
    expect(cleanAppVersion(token)).toBeNull();
  });

  it('never throws, for a value whose conversion throws', () => {
    const hostile = { toString: () => { throw new Error('boom'); } };
    expect(cleanAppVersion(hostile)).toBeNull();
  });

  prop.prop([fc.string({ unit: 'binary' })])('returns null or a string that matches the pattern and that redaction leaves as it is', (raw) => {
    const clean = cleanAppVersion(raw);
    if (clean === null) return;
    expect(clean).toMatch(APP_VERSION_PATTERN);
    expect(redactText(clean)).toBe(clean);
  });

  prop.prop([fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,20}$/)])('keeps a short version that has no secret shape', (raw) => {
    fc.pre(redactText(raw) === raw);
    expect(cleanAppVersion(raw)).toBe(raw);
  });
});

describe('appSourceLabel', () => {
  it.each([
    ['env', 'SMOKEJUMPER_APP_VERSION'],
    ['config', 'the config'],
    ['package.json', 'package.json'],
    ['meta', 'a meta tag of the page'],
    ['next-data', 'the Next.js build id of the page'],
    ['header', 'the x-app-version header'],
    ['ai', 'read from the page by the AI review, not verified'],
  ] as const)('labels %s as %j', (source, label) => {
    expect(appSourceLabel(source)).toBe(label);
  });

  it('has a label for every source', () => {
    expect(APP_VERSION_SOURCES).toEqual(['env', 'config', 'package.json', 'meta', 'next-data', 'header', 'ai']);
  });
});
