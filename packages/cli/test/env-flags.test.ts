import { describe, expect, it } from 'vitest';
import { ciIsSet, isSet } from '../src/env';

describe('isSet: a switch in the environment', () => {
  it.each([undefined, '', '0', 'false', 'FALSE', 'False'])('%j is off', (value) => {
    expect(isSet(value)).toBe(false);
  });

  it.each(['1', 'true', 'yes', 'on', 'anything', ' '])('%j is on', (value) => {
    expect(isSet(value)).toBe(true);
  });
});

describe('ciIsSet: the CI variable', () => {
  it('is on for a CI that is set and off when it is missing, empty, 0 or false', () => {
    expect(ciIsSet({ CI: 'true' })).toBe(true);
    expect(ciIsSet({ CI: '1' })).toBe(true);
    expect(ciIsSet({})).toBe(false);
    expect(ciIsSet({ CI: '' })).toBe(false);
    expect(ciIsSet({ CI: '0' })).toBe(false);
    expect(ciIsSet({ CI: 'false' })).toBe(false);
  });

  it('reads CI and no other variable', () => {
    expect(ciIsSet({ GITHUB_ACTIONS: 'true', SMOKEJUMPER_PLAIN: '1' })).toBe(false);
  });
});
