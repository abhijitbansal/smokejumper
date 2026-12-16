import { describe, expect, it } from 'vitest';
import { BLANKET_REASON, DEFAULT_SECURITY_RULES, parseSecurityPattern, SECURITY_RULES, securityPatternProblem } from '../src/index';

const ACCEPTED = 'secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure';

describe('security rules', () => {
  it('lists the seven rules in report order and switches all of them on by default', () => {
    expect(SECURITY_RULES.join(', ')).toBe(ACCEPTED);
    expect(DEFAULT_SECURITY_RULES).toEqual(Object.fromEntries(SECURITY_RULES.map((r) => [r, true])));
  });
});

describe('parseSecurityPattern', () => {
  it.each([
    ['missing-headers', { rule: 'missing-headers' }],
    ['cookie-flags  theme', { rule: 'cookie-flags', glob: 'theme' }],
    ['  mixed-content cdn.example.test/** ', { rule: 'mixed-content', glob: 'cdn.example.test/**' }],
  ])('parses %j', (entry, parsed) => {
    expect(parseSecurityPattern(entry)).toEqual(parsed);
  });
});

describe('securityPatternProblem', () => {
  it.each([
    ['missing-headers', null],
    ['open-cors /api/**', null],
    ['missing-header', `"missing-header": unknown security rule "missing-header"; accepted: ${ACCEPTED}`],
    ['* referrer-policy', `"* referrer-policy": ${BLANKET_REASON}`],
    ['cookie-flags *', `"cookie-flags *": ${BLANKET_REASON}`],
    ['cookie-flags **', `"cookie-flags **": ${BLANKET_REASON}`],
  ])('securityPatternProblem(%j)', (entry, problem) => {
    expect(securityPatternProblem(entry)).toBe(problem);
  });
});
