import { describe, expect, it } from 'vitest';
import { prepareRun } from '../src/commands/run';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

const project = () =>
  tempProject({
    'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n",
    'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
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
