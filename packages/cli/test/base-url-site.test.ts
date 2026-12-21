import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { scanEarlier, type CurrentRun } from '../src/compare/scan';
import { siteKey, withoutQuery } from '../src/provenance/shown';
import { makeTempDir } from '../../../test/helpers/tmp';
import { pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

// S12 of the 0.4.0 security review: run.baseURL keeps the origin and the path, and no query, since a query may hold a bypass token
// under a name no rule knows. Compare matches runs by the address, so an old run that kept its query must still match a new one.

describe('withoutQuery', () => {
  it.each([
    ['https://preview.test/?x-vercel-protection-bypass=abcdef123456', 'https://preview.test/'],
    ['https://preview.test/app/shop?token=abc#top', 'https://preview.test/app/shop'],
    ['http://localhost:3100/app/?a=1&b=2', 'http://localhost:3100/app/'],
    ['https://ci:pw@preview.test:8443/p?q=1', 'https://preview.test:8443/p'],
    ['https://preview.test/p#frag', 'https://preview.test/p'],
  ])('%s is %s', (given, kept) => {
    expect(withoutQuery(given)).toBe(kept);
  });

  it.each(['http://localhost:3100', 'https://preview.test/app/', 'http://localhost:3100/a/b', 'not an address', ''])(
    'leaves %j as it was typed: it has no query to drop',
    (given) => {
      expect(withoutQuery(given)).toBe(given);
    },
  );
});

describe('siteKey', () => {
  it('reads an address with a query, one with a trailing slash and one without as the same site', () => {
    const key = siteKey('http://localhost:3100');
    expect(siteKey('http://localhost:3100/')).toBe(key);
    expect(siteKey('http://localhost:3100/?x-vercel-protection-bypass=abcdef123456')).toBe(key);
    expect(siteKey('http://localhost:3100/app')).not.toBe(key);
    expect(siteKey('http://localhost:3101')).not.toBe(key);
  });
});

const GROUP = 'pr-42';
const BASE = 'http://localhost:3100';
const id = (day: number): string => `202612${String(day).padStart(2, '0')}-100000-a1b0`;

function reportAt(runId: string, baseURL: string): Report {
  const base = richReport();
  return reportOf(runId, [pageOf('/a', 375)], { run: { ...base.run, id: runId, runName: null, command: 'run', baseURL }, findings: [base.findings[0] as Report['findings'][number]] });
}

describe('compare matches runs by the address without its query', () => {
  const current = (baseURL: string): CurrentRun => ({ id: id(20), name: null, command: 'run', baseURL });

  async function scan(earlier: string, now: string) {
    const runsDir = join(await makeTempDir('sj-site-'), 'runs');
    await writeRun(runsDir, id(3), reportAt(id(3), earlier), {});
    return scanEarlier(runsDir, current(now));
  }

  it('an old run that kept its query matches a new run that dropped it', async () => {
    const found = await scan(`${BASE}/?x-vercel-protection-bypass=abcdef123456`, BASE);
    expect(found.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(found.runs[0]?.rec.baseURL).toBe(`${BASE}/`);
  });

  it('a new run matches an old one that kept its query, and a run of another site stays out', async () => {
    expect((await scan(BASE, `${BASE}/?token=abcdef123456`)).runs).toHaveLength(1);
    expect((await scan('http://other.test/?x=1', BASE)).runs).toHaveLength(0);
  });
});
