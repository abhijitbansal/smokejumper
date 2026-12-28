/** What a spec and the config take for the checks `outside-links` (D600, D601) and `keyboard` (D602). */
import { describe, expect, it } from 'vitest';
import { IGNORABLE_CHECKS, parseSpec, resolveConfig } from '../src/index';

const spec = (checks: string) => `---\nroute: /\npurpose: test\nstatus: approved\nchecks:\n${checks}---\n`;
const parse = (checks: string) => parseSpec(spec(checks), '/p/smokejumper/specs/home.md', '/p').spec.frontmatter.checks;
const configOf = (checks: object) => resolveConfig({ baseURL: 'http://x', checks }, '/r', null).checks;

describe('checks.outside-links', () => {
  it('tells a config that says nothing from one that turns the check on', () => {
    expect(configOf({})['outside-links']).toEqual({});
    expect(configOf({ 'outside-links': { enabled: true } })['outside-links']).toEqual({ enabled: true });
    expect(configOf({ 'outside-links': { enabled: false } })['outside-links']).toEqual({ enabled: false });
  });

  it.each(['example.org/**', '*.example.org/docs/*', 'example.org'])('takes the pattern %s in a spec', (pattern) => {
    expect(parse(`  outside-links:\n    ignore: [{ pattern: "${pattern}", reason: moved }]\n`)).toEqual({ 'outside-links': { ignore: [{ pattern, reason: 'moved' }] } });
  });

  it.each(['*', '**', '**/*', '*/**', '/**'])('refuses %s, which would hide every dead link', (pattern) => {
    expect(() => parse(`  outside-links:\n    ignore: ["${pattern}"]\n`)).toThrow(/blanket suppressions are not allowed/);
  });

  it('asks for an address without its scheme', () => {
    expect(() => parse('  outside-links:\n    ignore: ["https://example.org/**"]\n')).toThrow('write the address without "https://": example.org/**');
  });

  it('is among the checks a config may ignore', () => {
    expect(IGNORABLE_CHECKS).toContain('outside-links');
  });
});

describe('checks.keyboard', () => {
  it('is on unless the config switches it off', () => {
    expect(configOf({}).keyboard).toEqual({ enabled: true });
  });

  it('takes a selector', () => {
    expect(parse('  keyboard:\n    ignore: [{ pattern: ".map-canvas", reason: mouse only }]\n')).toEqual({ keyboard: { ignore: [{ pattern: '.map-canvas', reason: 'mouse only' }] } });
  });

  it('refuses a selector of the whole page', () => {
    expect(() => parse('  keyboard:\n    ignore: ["body"]\n')).toThrow(/blanket suppressions are not allowed/);
  });

  it('is among the checks a config may ignore', () => {
    expect(IGNORABLE_CHECKS).toContain('keyboard');
  });
});
