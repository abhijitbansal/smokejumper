// R4 of the second 0.4.0 review: no known secret may change the host of `run.baseURL`. A Basic user name that is an ordinary word
// (`frontend`, the name of the company) is no secret at all, and a secret that happens to be a part of the host leaves the host alone.
// The path of the address is still scrubbed: a secret may stand there.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport } from '../src/commands/shared';
import { storedAddress } from '../src/provenance/shown';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

const basic = (userAndPassword: string): string => `Basic ${Buffer.from(userAndPassword, 'utf8').toString('base64')}`;

/** The `run.baseURL` of a report made for `baseURL` with the headers of the config. */
async function storedBaseUrl(baseURL: string, headers: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('sj-base-url-secrets-');
  const f = fakeIo(dir, { PATH: process.env.PATH });
  const config = resolveConfig({ baseURL, http: { headers } }, dir, null);
  const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [], warnings: [] };
  const { report } = await buildRunReport(
    { io: f.io, opts: {}, config, mode: 'run', baseURL, reachableURL: baseURL, specs: [], targets: [], changed: { base: 'main', impact } },
    { useBaseline: false },
  );
  return report.run.baseURL;
}

describe('storedAddress', () => {
  const scrub = (text: string): string => text.split('s3cret-passw0rd').join('REDACTED');

  it.each([
    ['a path with a slash', 'https://h.test/s3cret-passw0rd/x', 'https://h.test/REDACTED/x'],
    ['a path typed with a backslash', 'https://h.test\\s3cret-passw0rd\\x', 'https://h.test\\REDACTED\\x'],
    ['a host that holds the secret', 'https://s3cret-passw0rd.test/x', 'https://s3cret-passw0rd.test/x'],
    ['an address in capitals', 'HTTPS://H.test/s3cret-passw0rd', 'HTTPS://H.test/REDACTED'],
    ['a text that is no address', 'not an address s3cret-passw0rd', 'not an address REDACTED'],
  ])('scrubs only what follows the host of %s', (_name, given, stored) => {
    expect(storedAddress(given, scrub)).toBe(stored);
  });
});

describe('run.baseURL with known secrets', () => {
  it('keeps a host that holds the user name of a Basic header', async () => {
    const headers = { authorization: basic('frontend-user:s3cret-passw0rd') };

    expect(await storedBaseUrl('https://frontend-user.example.com/app', headers)).toBe('https://frontend-user.example.com/app');
  });

  it.each([
    ['the whole host', 'https://staging.example.com/app', 'staging.example.com'],
    ['a part of the host', 'https://staging.example.com/app', 'example.com'],
    ['the first label of a host with a port', 'http://frontend-user.test:3000/', 'frontend-user'],
  ])('keeps the host when a known secret is %s', async (_name, baseURL, secret) => {
    expect(await storedBaseUrl(baseURL, { 'x-env': secret })).toBe(baseURL);
  });

  it('still takes a secret out of the path', async () => {
    expect(await storedBaseUrl('https://h.test/s3cret-passw0rd/x', { 'x-key': 's3cret-passw0rd' })).toBe('https://h.test/REDACTED/x');
  });

  it('takes the password of a Basic header out of the path and keeps the host (control for the user name)', async () => {
    const headers = { authorization: basic('frontend-user:s3cret-passw0rd') };

    expect(await storedBaseUrl('https://frontend-user.example.com/s3cret-passw0rd', headers)).toBe('https://frontend-user.example.com/REDACTED');
  });
});
