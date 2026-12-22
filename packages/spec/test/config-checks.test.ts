import { describe, expect, it } from 'vitest';
import { DEFAULT_SECURITY_RULES, resolveConfig } from '../src/index';

const resolve = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);
const ACCEPTED = 'secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure';

describe('resolveConfig checks.security', () => {
  it('the security check is on with every rule on by default', () => {
    expect(resolve({}).checks).toEqual({ security: { enabled: true, rules: DEFAULT_SECURITY_RULES }, a11y: { gate: false } });
  });

  it('switches one rule off and leaves the other six on', () => {
    const { rules } = resolve({ checks: { security: { rules: { 'missing-headers': false } } } }).checks.security;
    expect(rules).toEqual({ ...DEFAULT_SECURITY_RULES, 'missing-headers': false });
  });

  it('switches the whole check off and keeps the rule switches as given', () => {
    expect(resolve({ checks: { security: { enabled: false } } }).checks.security).toEqual({ enabled: false, rules: DEFAULT_SECURITY_RULES });
  });

  it.each([
    [{ checks: { perf: {} } }, 'unknown config key "checks.perf"; accepted keys: security, a11y'],
    [{ checks: { security: { rule: {} } } }, 'unknown config key "checks.security.rule"; accepted keys: enabled, rules'],
    [{ checks: { security: { rules: { 'missing-header': false } } } }, `unknown config key "checks.security.rules.missing-header"; accepted keys: ${ACCEPTED}`],
  ])('rejects %j', (config, message) => {
    expect(() => resolve(config)).toThrow(message);
  });

  it('rejects a switch that is not a boolean, naming the key', () => {
    expect(() => resolve({ checks: { security: { enabled: 'no' } } })).toThrow(/invalid config key "checks\.security\.enabled"/);
    expect(() => resolve({ checks: { security: { rules: { 'open-cors': 0 } } } })).toThrow(/invalid config key "checks\.security\.rules\.open-cors"/);
  });

  it.each([
    [{ checks: [] }, /invalid config key "checks"/],
    [{ checks: { security: 'off' } }, /invalid config key "checks\.security"/],
    [{ checks: { security: { rules: [] } } }, /invalid config key "checks\.security\.rules"/],
  ])('rejects %j, a section that is not an object', (config, message) => {
    expect(() => resolve(config)).toThrow(message);
  });
});

describe('resolveConfig checks.a11y', () => {
  it.each([
    ['left out', {}, false],
    ['an empty section', { checks: { a11y: {} } }, false],
    ['set to false', { checks: { a11y: { gate: false } } }, false],
    ['set to true', { checks: { a11y: { gate: true } } }, true],
  ])('accessibility findings fail a run only when gate is true: %s', (_name, config, gate) => {
    expect(resolve(config).checks.a11y).toEqual({ gate });
  });

  it('rejects a wrong key, listing the accepted one', () => {
    expect(() => resolve({ checks: { a11y: { gates: true } } })).toThrow(/unknown config key "checks\.a11y\.gates"; accepted keys: gate$/);
  });

  it('tells a config that holds an ignore list where the list goes', () => {
    expect(() => resolve({ checks: { a11y: { ignore: ['label'] } } })).toThrow(
      'unknown config key "checks.a11y.ignore"; accepted keys: gate (an ignore list is checks.a11y.ignore in the frontmatter of a spec file, not in this config)',
    );
  });

  it.each([
    [{ checks: { a11y: { gate: 'yes' } } }, /invalid config key "checks\.a11y\.gate"/],
    [{ checks: { a11y: true } }, /invalid config key "checks\.a11y"/],
  ])('rejects %j', (config, message) => {
    expect(() => resolve(config)).toThrow(message);
  });
});
