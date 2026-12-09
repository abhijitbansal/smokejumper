import { describe, expect, it } from 'vitest';
import { nodeVersionProblem } from '../src/node-version';

describe('nodeVersionProblem', () => {
  it('names the minimum 22.18 and the version it found, for a Node that is too old', () => {
    expect(nodeVersionProblem('20.19.0')).toBe('smokejumper needs Node 22.18 or later (found 20.19.0)');
  });

  it.each([
    ['22.18.0', 'exactly the minimum'],
    ['22.18.1', 'a patch above the minimum'],
    ['22.19.0', 'a minor above the minimum'],
    ['23.6.0', 'the first 23 that strips types by default'],
    ['23.11.2', 'a later 23'],
    ['24.0.0', 'the next major, whose minor is lower'],
    ['24.7.0', 'the current line'],
    ['100.0.0', 'a three-digit major'],
  ])('accepts %s (%s)', (version) => {
    expect(nodeVersionProblem(version)).toBeNull();
  });

  it.each([
    ['22.17.9', 'one minor below the minimum'],
    ['22.0.0', 'the first 22'],
    ['21.7.3', 'an odd line below 22'],
    ['20.19.0', 'the previous LTS'],
    ['18.20.4', 'two LTS lines back'],
    ['9.11.2', 'a one-digit major that sorts above 22 as text'],
  ])('refuses %s (%s)', (version) => {
    expect(nodeVersionProblem(version)).toBe(`smokejumper needs Node 22.18 or later (found ${version})`);
  });

  it.each([
    ['23.0.0', 'the first 23'],
    ['23.2.0', 'a 23 before type stripping'],
    ['23.5.9', 'one minor below 23.6'],
  ])('refuses %s (%s) with a message that names both lines', (version) => {
    expect(nodeVersionProblem(version)).toBe(`smokejumper needs Node 22.18, 23.6 or later (found ${version})`);
  });

  it('reads a pre-release or build suffix by its numbers', () => {
    expect(nodeVersionProblem('22.18.0-nightly20261201')).toBeNull();
    expect(nodeVersionProblem('22.17.0-rc.1')).toBe('smokejumper needs Node 22.18 or later (found 22.17.0-rc.1)');
  });

  it('lets a version string it cannot read through, since it cannot tell', () => {
    expect(nodeVersionProblem('')).toBeNull();
    expect(nodeVersionProblem('banana')).toBeNull();
  });
});
