/**
 * A page decides how long its URLs, names and messages are, so no one of them may decide how long the report is: a
 * report too long for one JavaScript string cannot be written, and the run loses it. These rows use modest sizes and
 * assert the size of what is written, which grows the same way at any size.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { security } from '@smokejumper/checks';
import { buildReport, type CheckContext, type RawFinding, type Report } from '@smokejumper/core';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { writeReportFiles } from '../src/commands/shared';
import { tempProject } from './helpers';
import { DEFAULT_FOLDER } from './specs-folder-default';

// built from parts, so no committed file holds a secret-shaped string
const GITHUB = 'gh' + 'p_' + 'a1B2'.repeat(9);
const VALUE = 'aaaaaaaaaaaaaaaa';

/** The findings and warnings of the `security` check for a page that makes these requests and serves nothing else. */
async function securityOf(urls: readonly string[]): Promise<{ findings: RawFinding[]; warnings: string[] }> {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = {
    on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler),
    url: () => 'http://app.test/a',
    mainFrame: () => null,
    evaluate: () => Promise.resolve(null),
  } as unknown as Page;
  const check = security.create({ origin: 'http://app.test', devServer: false, suppressions: [] } as unknown as CheckContext);
  await check.setup(page);
  for (const url of urls) handlers['request']?.({ url: () => url, isNavigationRequest: () => false, frame: () => null });
  await check.collect(page);
  return { findings: await check.evaluate(), warnings: check.warnings?.() ?? [] };
}

const reportOf = (findings: RawFinding[], url = 'http://app.test/a'): Report =>
  buildReport(
    {
      pages: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-16T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      findings: findings.map((f) => ({ ...f, route: '/a', url, viewport: 1440, evidence: {} })),
    },
    { toolVersion: '1.2.3', runId: 'r1', mode: 'crawl', baseURL: 'http://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
    { baseline: null, specs: [] },
  );

async function written(report: Report): Promise<Record<string, string>> {
  const dir = await tempProject();
  await writeReportFiles(dir, report, {}, DEFAULT_FOLDER);
  const names = ['report.json', 'report.html', 'junit.xml', 'summary.md'];
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(join(dir, name), 'utf8')])));
}

describe('a report of a page with oversized values', () => {
  // the reviewer's shape: a long path and many credential parameters, each of which repeated the whole path
  const params = Array.from({ length: 400 }, (_, i) => `token-${i}=${VALUE}`);
  const hostile = `https://t.test/${'a'.repeat(10_000)}?${params.join('&')}&zz-last=${GITHUB}`;
  const shown = `https://t.test/${'a'.repeat(199)}…[+9801 characters #`;

  it('lists at most 20 findings of a rule, says how many it left out, and stays small', async () => {
    const { findings, warnings } = await securityOf([hostile]);
    const urlFindings = findings.filter((f) => f.details?.ruleId === 'secret-in-url');
    expect(urlFindings).toHaveLength(20);
    expect(warnings).toContain('security: secret-in-url: 381 more finding(s) on this page are not listed (at most 20 per rule and 60 per page)');
    const files = await written(reportOf(findings));
    expect(files['report.json']?.length).toBeLessThan(100_000);
    expect(files['report.json']).not.toContain(GITHUB.slice(4));
  });

  it('keeps a secret of a known shape ahead of parameters that only look like credentials', async () => {
    const { findings } = await securityOf([hostile]);
    expect(findings.filter((f) => f.details?.kind === 'github-token').map((f) => f.target)).toEqual(['secret-in-url t.test zz-last']);
  });

  it('cuts the path it shows to 200 characters', async () => {
    const { findings } = await securityOf([hostile]);
    expect(findings[0]?.message).toContain(shown);
  });

  it('keeps two long parameter names with one start apart', async () => {
    const start = 'token-' + 'n'.repeat(5_000);
    const { findings } = await securityOf([`https://t.test/p?${start}a=${VALUE}&${start}b=${VALUE}`]);
    expect(reportOf(findings).findings).toHaveLength(2);
    expect(findings.every((f) => f.message.length < 600 && f.target.length < 200)).toBe(true);
  });

  // a value of another check, repeated in many findings: none of them may carry it whole into the report
  it('cuts every string of the report after redaction, so one huge value cannot stop the files being written', async () => {
    const long = `http://app.test/${'p'.repeat(200_000)}?token=abc`;
    const raws: RawFinding[] = Array.from({ length: 20 }, (_, i) => ({
      checkId: 'failed-requests',
      severity: 'high',
      gating: true,
      message: `GET ${long} returned 404 (${i})`,
      target: `GET /${i} 404`,
      request: { method: 'GET', url: long },
      details: { nested: { list: [long] } },
    }));
    const files = await written(reportOf(raws, long));
    expect(files['report.json']?.length).toBeLessThan(1_500_000);
    expect(files['report.json']).toContain('characters #');
    expect(files['report.json']).not.toContain('p'.repeat(10_001));
  });
});
