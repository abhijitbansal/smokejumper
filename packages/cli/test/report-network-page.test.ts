/** A request log of a run folder, through `buildReportExtras` and `renderHtml`, to the page a reader opens (D407). */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import { buildReportExtras } from '../src/commands/report-extras';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';

const RUN_ID = '20261214-101500-a1b2';
const ORIGIN = 'http://localhost:3000';
const SECRET = 'abc123SECRET';

/** The page of a run of one page pass whose log holds `log`. */
async function pageFor(log: unknown[], findings: Finding[] = []): Promise<string> {
  const runs = await makeTempDir('sj-net-page-');
  const report = reportOf(RUN_ID, [pageOf('/a', 1440)], { findings });
  const dir = await writeRun(runs, RUN_ID, report, { 'requests/a@1440.json': log });
  return renderHtml(report, await buildReportExtras(dir, report));
}

const hostile = { method: '<x>M', resourceType: '<u>t</u>' };
const hostileUrl = (path: string): string => `${ORIGIN}${path}?token=${SECRET}&q="><img src=x onerror=1>`;

describe('the Network tab of a page that did not load (F3)', () => {
  // as a run records a page that answers with a file to download
  const unreachable = {
    id: 'aaaaaaaaaaaa', fingerprint: 'a'.repeat(64), source: 'page' as const, severity: 'high' as const, status: 'new' as const, gating: true,
    route: '/a', url: `${ORIGIN}/a`, viewports: [1440], message: 'Page did not load: page.goto: Download is starting', evidence: {}, details: { kind: 'unreachable' },
  };
  const aborted = [entry({ url: `${ORIGIN}/a`, resourceType: 'document', status: 200, failure: 'net::ERR_ABORTED' })];

  it('lists the request for the page as failed, and says nowhere that it is not a failure', async () => {
    const html = await pageFor(aborted, [unreachable]);
    expect(html).toContain('data-net-row="failed"');
    expect(html).toContain('so the page did not load. The usual cause is an address that answers with a file to download.');
    expect(html).not.toContain('This is not a failure.');
    expect(html).not.toContain('It is not counted as a failure.');
  });

  it('keeps an aborted document request of a page that loaded as cancelled', async () => {
    const html = await pageFor(aborted);
    expect(html).toContain('1 request was cancelled by the browser. This is not a failure.');
    expect(html).not.toContain('data-net-row="failed"');
  });
});

describe('the report page of a run whose request log is hostile', () => {
  it('shows the failed and the cancelled request with the token redacted and every text escaped', async () => {
    const html = await pageFor([
      entry({ ...hostile, url: hostileUrl('/api/bad'), status: undefined, failure: `"><script>alert(1)</script> at http://h/?token=${SECRET}` }),
      entry({ url: hostileUrl('/api/left'), status: 200, failure: 'net::ERR_ABORTED' }),
    ]);
    // positive control: both requests are on the page, with their redacted address
    expect(html).toContain('/api/bad?token=REDACTED');
    expect(html).toContain('/api/left?token=REDACTED');
    expect(html).toContain('1 request was cancelled by the browser. This is not a failure.');
    expect(html).not.toContain(SECRET);
    expect(html).toContain('&lt;x&gt;M');
    expect(html).toContain('&lt;u&gt;t&lt;/u&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    for (const raw of ['<script>alert', '<img src=x', '<x>M', '<u>t']) expect(html).not.toContain(raw);
  });

  it('says why a request that the server answered and the browser cancelled is not a failure', async () => {
    const html = await pageFor([entry({ url: `${ORIGIN}/api/x`, status: 200, failure: 'net::ERR_ABORTED' })]);
    expect(html).toContain('The server answered 200, but the browser stopped the request before the whole answer had arrived (net::ERR_ABORTED).');
    expect(html).not.toContain('data-net-row="failed"');
  });
});
