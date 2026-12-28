// `colorSchemes` (D572, issue #16): the schemes a page is checked in, in the config and per spec.
import { describe, expect, it } from 'vitest';
import { parseSpec, resolveConfig, serializeSpec, SPEC_KEY_ORDER } from '../src/index';

const resolved = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);
const parsed = (text: string) => parseSpec(text, '/r/smokejumper/specs/a.md', '/r').spec;
const specOf = (extra: string) => parsed(`---\nroute: /a\npurpose: p\n${extra}---\n`).frontmatter;

describe('config colorSchemes', () => {
  it('is light alone by default', () => {
    expect(resolved({}).colorSchemes).toEqual(['light']);
  });

  it.each([[['dark']], [['light', 'dark']], [['dark', 'light']]])('takes %j', (schemes) => {
    expect(resolved({ colorSchemes: schemes }).colorSchemes).toEqual(schemes);
  });

  it.each([
    ['an empty list', [], 'colorSchemes'],
    ['a repeat', ['dark', 'dark'], 'colorSchemes holds each scheme once'],
    ['another word', ['light', 'sepia'], 'colorSchemes.1'],
    ['no list', 'dark', 'colorSchemes'],
  ])('refuses %s', (_what, value, said) => {
    expect(() => resolved({ colorSchemes: value })).toThrow(said);
  });
});

describe('spec colorSchemes', () => {
  it('round trips after viewports', () => {
    const frontmatter = specOf('viewports: [375]\ncolorSchemes: [light, dark]\n');
    expect(frontmatter.colorSchemes).toEqual(['light', 'dark']);
    expect(SPEC_KEY_ORDER.indexOf('colorSchemes')).toBe(SPEC_KEY_ORDER.indexOf('viewports') + 1);
    expect(parsed(serializeSpec(frontmatter, '')).frontmatter.colorSchemes).toEqual(['light', 'dark']);
  });

  it('is absent when the spec does not write it, so that the config decides', () => {
    expect(specOf('').colorSchemes).toBeUndefined();
  });

  it.each(['[]', '[dark, dark]', '[sepia]'])('refuses %s', (value) => {
    expect(() => specOf(`colorSchemes: ${value}\n`)).toThrow('colorSchemes');
  });
});
