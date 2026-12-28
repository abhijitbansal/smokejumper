import { defaultChecks, outsideLinks, outsideLinksByConfig } from '@smokejumper/checks';
import { resolveConfig } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { checksOfRun } from '../src/commands/checks-on';

const configOf = (checks: Record<string, unknown>) => resolveConfig({ baseURL: 'http://x', checks }, '/r', null);
const off = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { enabled: false }]));
/** The checks that can fail a run under the default config, without `--dev-server`. */
const GATING = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'broken-links', 'perf'];
const WARNING =
  'checks: every check that can fail a run is switched off (checks.<id>.enabled), so this run fails only for a page that does not load or is redirected, and for a journey';

describe('checksOfRun', () => {
  it('runs every check and says nothing when none is switched off', () => {
    const made = checksOfRun(configOf({}), false);
    expect(made.checks).toEqual(defaultChecks);
    expect(made.off).toEqual([]);
    expect(made.warning).toBeNull();
  });

  // unset, the check decides from the app's address; only the config's yes turns it on for an app on this machine (D601)
  it.each([
    ['unset', {}, outsideLinks],
    ['true', { 'outside-links': { enabled: true } }, outsideLinksByConfig],
  ])('hands outside-links the config’s word on an app on this machine: %s', (_name, checks, check) => {
    expect(check).toBeDefined();
    expect(checksOfRun(configOf(checks), false).checks.find((c) => c.id === 'outside-links')).toBe(check);
  });

  it('leaves a check that is off out of the run and names it', () => {
    const made = checksOfRun(configOf(off('vitals', 'layout')), false);
    const ran = made.checks.map((c) => c.id);
    expect(ran).not.toContain('vitals');
    expect(ran).not.toContain('layout');
    expect(ran).toHaveLength(defaultChecks.length - 2);
    expect(made.off).toEqual(['layout', 'vitals']);
    expect(made.warning).toBeNull();
  });

  it('warns when every check that can fail a run is off', () => {
    expect(checksOfRun(configOf(off(...GATING)), false).warning).toBe(WARNING);
  });

  it.each(GATING)('does not warn while %s is on', (id) => {
    expect(checksOfRun(configOf(off(...GATING.filter((other) => other !== id))), false).warning).toBeNull();
  });

  it('does not warn while the accessibility check is on and gates', () => {
    expect(checksOfRun(configOf({ ...off(...GATING), a11y: { gate: true } }), false).warning).toBeNull();
  });

  it('warns when the accessibility check that would gate is off too', () => {
    expect(checksOfRun(configOf({ ...off(...GATING), a11y: { enabled: false, gate: true } }), false).warning).toBe(WARNING);
  });

  it('counts duplicate-requests and perf as unable to fail a run with --dev-server', () => {
    const rest = GATING.filter((id) => id !== 'duplicate-requests' && id !== 'perf');
    expect(checksOfRun(configOf(off(...rest)), true).warning).toBe(WARNING);
    expect(checksOfRun(configOf(off(...rest)), false).warning).toBeNull();
  });

  it('does not warn for a config that switches off only checks that never fail a run', () => {
    expect(checksOfRun(configOf(off('layout', 'vitals', 'security', 'a11y')), false).warning).toBeNull();
  });

  // with --dev-server and nothing switched off, checks still can fail the run
  it('does not warn when nothing is switched off, with --dev-server', () => {
    expect(checksOfRun(configOf({}), true).warning).toBeNull();
  });
});
