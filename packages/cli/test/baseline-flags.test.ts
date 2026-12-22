import { describe, expect, it } from 'vitest';
import { runBaseline } from '../src/commands/baseline';
import { fakeIo } from './fake-io';
import { tempProject, configYaml } from './helpers';

const project = () => tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3000', framework: 'generic' }) });

describe('baseline flag combinations that make no sense exit 2 before anything runs', () => {
  it('--project without --crawl', async () => {
    const f = fakeIo(await project());
    expect(await runBaseline({ project: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --project only applies together with --crawl\n');
  });

  it('--crawl with --base-url (unchanged)', async () => {
    const f = fakeIo(await project());
    expect(await runBaseline({ crawl: 'http://localhost:3000', baseUrl: 'http://localhost:3000', project: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --base-url does not apply with --crawl: the crawl URL is the base\n');
  });
});
