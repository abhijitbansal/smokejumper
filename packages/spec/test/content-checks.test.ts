/** What a spec and the config take for the check `content` (D581). */
import { describe, expect, it } from 'vitest';
import { IGNORABLE_CHECKS, parseSpec } from '../src/index';

const spec = (checks: string) => `---\nroute: /\npurpose: test\nstatus: approved\nchecks:\n${checks}---\n`;
const parse = (checks: string) => parseSpec(spec(checks), '/p/smokejumper/specs/home.md', '/p').spec.frontmatter.checks;

describe('checks.content.ignore', () => {
  it('takes a selector', () => {
    expect(parse('  content:\n    ignore: [{ pattern: ".demo", reason: sample }]\n')).toEqual({ content: { ignore: [{ pattern: '.demo', reason: 'sample' }] } });
  });

  it('refuses a selector of the whole page', () => {
    expect(() => parse('  content:\n    ignore: ["body"]\n')).toThrow(/blanket suppressions are not allowed/);
  });

  it('is among the checks a config may ignore', () => {
    expect(IGNORABLE_CHECKS).toContain('content');
  });
});
