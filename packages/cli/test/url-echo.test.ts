import { describe, expect, it } from 'vitest';
import { prepareCrawl } from '../src/commands/crawl';
import { runPlan } from '../src/commands/plan';
import { prepareRun } from '../src/commands/run';
import { fakeIo } from './fake-io';
import { tempProject, configYaml } from './helpers';

// A URL a user typed is echoed in an error line. The password in it must not reach the terminal or a CI log (D178).
const BAD_URL = 'ftp://ci:s3cret@host.test';

const project = () => tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3000', framework: 'generic' }) });

describe('a URL argument that is rejected is echoed without its credentials', () => {
  it('run --base-url', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ baseUrl: BAD_URL }, f.io)).toBe(2);
    // positive control: this is the message under test, wording unchanged
    expect(f.stderr()).toBe('error: --base-url "ftp://REDACTED@host.test" is not an http(s) URL\n');
    expect(f.stderr()).not.toContain('s3cret');
  });

  it('plan --base-url', async () => {
    const f = fakeIo(await project());
    expect(await runPlan(['/x'], { baseUrl: BAD_URL }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --base-url "ftp://REDACTED@host.test" is not an http(s) URL\n');
    expect(f.stderr()).not.toContain('s3cret');
  });

  it('crawl <url>', async () => {
    const f = fakeIo(await project());
    expect(await prepareCrawl(BAD_URL, {}, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: "ftp://REDACTED@host.test" is not an http(s) URL\n');
    expect(f.stderr()).not.toContain('s3cret');
  });

  // The scheme forgotten: `new URL` reads `ci:` as the scheme, so the password is in what looks like a path
  describe('a URL typed without its scheme', () => {
    const NO_SCHEME = 'ci:s3cret@preview.example.com';

    it('run --base-url', async () => {
      const f = fakeIo(await project());
      expect(await prepareRun({ baseUrl: NO_SCHEME }, f.io)).toBe(2);
      expect(f.stderr()).toBe('error: --base-url "REDACTED@preview.example.com" is not an http(s) URL\n');
      expect(f.stderr()).not.toContain('s3cret');
    });

    it('plan --base-url', async () => {
      const f = fakeIo(await project());
      expect(await runPlan(['/x'], { baseUrl: NO_SCHEME }, f.io)).toBe(2);
      expect(f.stderr()).toBe('error: --base-url "REDACTED@preview.example.com" is not an http(s) URL\n');
      expect(f.stderr()).not.toContain('s3cret');
    });

    it('crawl <url>', async () => {
      const f = fakeIo(await project());
      expect(await prepareCrawl(NO_SCHEME, {}, f.io)).toBe(2);
      expect(f.stderr()).toBe('error: "REDACTED@preview.example.com" is not an http(s) URL\n');
      expect(f.stderr()).not.toContain('s3cret');
    });

    it('a rejected URL with no credentials is echoed unchanged (control)', async () => {
      const f = fakeIo(await project());
      expect(await prepareRun({ baseUrl: 'ftp://host.test/x' }, f.io)).toBe(2);
      expect(f.stderr()).toBe('error: --base-url "ftp://host.test/x" is not an http(s) URL\n');
    });
  });

  it('a token in the query of a rejected URL is redacted too', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ baseUrl: 'ftp://host.test/?token=abc123xyz' }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --base-url "ftp://host.test/?token=REDACTED" is not an http(s) URL\n');
  });
});
