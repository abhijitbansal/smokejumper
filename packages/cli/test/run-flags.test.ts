import { describe, expect, it } from 'vitest';
import { prepareRun } from '../src/commands/run';
import { planPerf } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

const project = () =>
  tempProject({
    'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n",
    'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
  });

const projectWithPerf = (perf: object) =>
  tempProject({
    'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: 'http://localhost:3000', framework: 'generic', perf })};\n`,
    'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
  });

describe('perf.longRequests reaches the run plan', () => {
  it('a run keeps the list in the plan, apart from the thresholds', async () => {
    const f = fakeIo(await projectWithPerf({ longRequests: ['/api/poll/**'], slowFailMs: 20000 }));
    const args = await prepareRun({}, f.io);
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    const plan = planPerf(args.config.perf);
    expect(plan).toMatchObject({ longRequests: ['/api/poll/**'] });
    expect(plan.thresholds).not.toHaveProperty('longRequests');
    expect(plan.thresholds).not.toHaveProperty('gateBudgets');
    expect(plan.thresholds).toMatchObject({ slowWarnMs: 5000, slowFailMs: 20000 });
  });

  it('a run with no perf.longRequests hands an empty list', async () => {
    const f = fakeIo(await projectWithPerf({}));
    const args = await prepareRun({}, f.io);
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    expect(planPerf(args.config.perf).longRequests).toEqual([]);
  });
});

describe('run --allow-empty only means something together with --spec', () => {
  it('--changed --allow-empty without --spec exits 2 before the diff is read', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ changed: true, base: 'main', allowEmpty: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --spec\n');
  });

  it('without --changed it still exits 2 with the older message', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ allowEmpty: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --changed\n');
  });

  it('with --spec the new check does not fire: a --spec that matches nothing still exits 2 for its own reason (control)', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ changed: true, base: 'main', allowEmpty: true, spec: 'nomatch' }, f.io)).toBe(2);
    expect(f.stderr()).toContain('error: --spec "nomatch" matches no spec. Spec ids: page');
    expect(f.stderr()).not.toContain('--allow-empty only applies');
  });
});
