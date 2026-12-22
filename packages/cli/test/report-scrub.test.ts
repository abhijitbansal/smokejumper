// The known secrets of a run in the text of its report (D424): every text is masked as the report is built, before anything is cut;
// the routes and what names a file or links two parts of the report stay. Built by hand, for what one run cannot produce: a
// crash, a judge's words and a text longer than a report keeps.
import { describe, expect, it } from 'vitest';
import { truncate } from '@smokejumper/ai';
import { buildReport } from '@smokejumper/core';
import { renderHtml, renderJson, renderJunit, renderMarkdown } from '@smokejumper/report';
import { flowOf, meta, outcome, pageOf, raw, spec } from '../../core/test/report-builder-helpers';
import { scrubberFor } from '../src/provenance/known-secrets';
import { scrubFound } from '../src/report-scrub';

const SECRET = 'hunter2-long-value';
const HEAD = SECRET.slice(0, 8);
const scrub = scrubberFor([SECRET]);
const said = `the page shows ${SECRET}`;

const built = (crash?: string) =>
  buildReport(
    outcome([raw({ checkId: 'flow', target: 'flow:f:0', message: said, details: { flowId: 'f', stepIndex: 0, ruleId: 'r', note: said } })], {
      pages: [pageOf({ url: `http://localhost:3100/a?v=${SECRET}`, specId: 'a' })],
      flows: [flowOf({ status: 'failed', steps: [{ index: 0, text: `open ${SECRET}`, status: 'failed', error: said }], expect: { text: said, status: 'failed', error: said, proposed: [{ target: { text: SECRET } }] }, error: said })],
      judgments: [{ specId: 'a', route: '/a', invariant: said, verdict: 'fail', reason: said, evidence: {} }],
      judgeInputs: [{ specId: 'a', route: '/a', url: `http://localhost:3100/a?v=${SECRET}`, viewport: 375, screenshot: 'screenshots/a-judge.png', snapshot: 'snapshots/a-judge.yml', reason: 'no model' }],
      warnings: [said],
    }),
    { ...meta, ...(crash === undefined ? {} : { crash }) },
    { baseline: null, specs: [spec('a', 'approved')], mask: (report) => scrubFound(report, scrub) },
  );

describe('known secrets in a built report', () => {
  it('are in no text of the report, of junit.xml, of summary.md or of the page, the crash text included', () => {
    const report = built(said);

    expect(report.warnings).toContain('run stopped early: the page shows REDACTED');
    expect(report.judgments[0]).toMatchObject({ reason: 'the page shows REDACTED', invariant: 'the page shows REDACTED' });
    const written = [renderJson(report), renderJunit(report), renderMarkdown(report), renderHtml(report)];
    expect(written.map((text) => text.includes(HEAD))).toEqual([false, false, false, false]);
  });

  it('leave a flow finding in the testcase of its flow in junit.xml', () => {
    const junit = renderJunit(built());

    expect(junit).toMatch(/<testcase name="flow:f"[^>]*>\s*<failure message="the page shows REDACTED"/);
  });

  it('are masked before the report cuts a long text, so no first part of one stays', () => {
    const message = `${'x'.repeat(9_990)} ${SECRET}`;
    const report = buildReport(outcome([raw({ message })]), meta, { baseline: null, specs: [], mask: (r) => scrubFound(r, scrub) });

    expect(report.findings[0]?.message).toBe(`${'x'.repeat(9_990)} REDACTED`);
  });

  it('keep the fingerprints and group keys of the same run with no secret known', () => {
    const plain = buildReport(outcome([raw({ target: `GET /data/${SECRET}` })]), meta, { baseline: null, specs: [] });
    const masked = buildReport(outcome([raw({ target: `GET /data/${SECRET}` })]), meta, { baseline: null, specs: [], mask: (r) => scrubFound(r, scrub) });

    expect(masked.findings.map((f) => [f.fingerprint, f.groupKey])).toEqual(plain.findings.map((f) => [f.fingerprint, f.groupKey]));
  });

  it('stay in a route, which other parts of the report and later runs read, and in the run-relative file names', () => {
    const report = buildReport(
      outcome([raw({ route: `/${SECRET}`, evidence: { screenshot: `screenshots/${SECRET}@375.png` } })], { pages: [pageOf({ route: `/${SECRET}` })] }),
      meta,
      { baseline: null, specs: [], mask: (r) => scrubFound(r, scrub) },
    );

    expect([report.findings[0]?.route, report.pages[0]?.route, report.findings[0]?.evidence.screenshot]).toEqual([`/${SECRET}`, `/${SECRET}`, `screenshots/${SECRET}@375.png`]);
  });
});

describe('a known secret that a text was cut inside', () => {
  const long = 'hunter2-long-value-0123456789';
  const cut = scrubberFor([long]);

  it.each([
    ['three dots', 'x hunter2-long-value-0...', 'x REDACTED...'],
    ['an ellipsis', 'x hunter2-l… and more', 'x REDACTED… and more'],
    ['the note of a cut name', '/data/hunter2-long…[+40 characters #1a2b3c4d]', '/data/REDACTED…[+40 characters #1a2b3c4d]'],
    ['exactly 8 characters', 'x hunter2-...', 'x REDACTED...'],
    ['two cuts in one text', 'hunter2-long… then hunter2-long-value...', 'REDACTED… then REDACTED...'],
    ['the whole value before a cut mark', `x ${long}...`, 'x REDACTED...'],
    // what a prompt, a saved page text and a snapshot end in when they are cut
    ['the line a cut page text ends in', 'x hunter2-long-value-0\n[truncated]', 'x REDACTED\n[truncated]'],
  ])('is masked before %s', (_name, text, out) => {
    expect(cut(text)).toBe(out);
  });

  it('is masked in the line that llm.jsonl gets for a prompt cut inside it', () => {
    const prompt = truncate(`the page says ${long} and more`, 'the page says '.length + 20);

    expect(cut(prompt)).toBe('the page says REDACTED\n[truncated]');
  });

  it.each([
    ['a first part of 7 characters', 'x hunter2...'],
    ['a first part with no cut mark after it', 'the branch hunter2-long-va is mine'],
    ['other text before a cut mark', 'a long title of a page...'],
    ['a first part at the end of a line that no cut made', 'the branch hunter2-long-va\nis mine'],
  ])('leaves %s as it is', (_name, text) => {
    expect(cut(text)).toBe(text);
  });
});
