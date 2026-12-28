/**
 * The `content` check, on fixture pages: each rule has a page that triggers it and pages with its look-alikes that must stay
 * quiet. The text shapes themselves are covered by `content-rules.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { content } from '../src/index';
import { createEnv, type Env } from './helpers';

describe('content check', () => {
  let env: Env;
  beforeAll(async () => {
    // the call of `clean-stuck-pending` is never answered
    env = await createEnv({ routes: { '/api/never': () => {} } });
  });
  afterAll(() => env.close());

  const run = async (page: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => {
    const r = await env.run({ path: `/content/${page}.html`, checks: [content], ...extra });
    // the page with a call that never ends is read while busy, and the run says so
    expect(r.warnings.filter((w) => !w.includes('measured while busy'))).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
    return r.findings;
  };
  const found = async (page: string) => (await run(page)).map((f) => [f.details?.['ruleId'], f.selector]);

  it('reports each value that stands where text belongs, one finding for alike elements, and never fails the run', async () => {
    const findings = await run('trigger-raw-value');
    expect(findings.map((f) => [f.details?.['ruleId'], f.selector, f.details?.['token'], f.details?.['sameKind']])).toEqual([
      ['raw-value', 'b', 'NaN', undefined],
      ['raw-value', '#greeting', '[object Object]', undefined],
      ['raw-value', 'em.due', 'Invalid Date', undefined],
      ['raw-value', 'tr:nth-of-type(1) > td.stock:nth-of-type(2)', 'undefined', 2],
    ]);
    expect(new Set(findings.map((f) => `${f.checkId} ${f.severity} ${f.gating}`))).toEqual(new Set(['content medium false']));
    expect(findings[0]!.message).toBe('"Total: $NaN" shows NaN where a value belongs');
    expect(findings[0]!.target).toBe('raw-value:b');
  });

  it('reports lorem ipsum and template marks that were never filled in', async () => {
    const findings = await run('trigger-placeholder-text');
    expect(findings.map((f) => [f.details?.['ruleId'], f.selector, f.details?.['token']])).toEqual([
      ['placeholder-text', 'p.intro:nth-of-type(1)', 'lorem ipsum'],
      ['placeholder-text', '#greeting', '{{ user.firstName }}'],
      ['placeholder-text', '#total', '${order.total}'],
    ]);
    expect(findings[1]!.message).toBe('"Hello {{ user.firstName }}" shows {{ user.firstName }}, which was never filled in');
  });

  it('reports a key shown in place of its text, and names the key', async () => {
    const findings = await run('trigger-translation-key');
    expect(findings.map((f) => [f.details?.['ruleId'], f.target])).toEqual([
      ['translation-key', 'translation-key:account.settings.title'],
      ['translation-key', 'translation-key:checkout.button.submit'],
      ['translation-key', 'translation-key:errors.form.required_field'],
    ]);
    expect(findings[1]!.message).toBe('The translation key checkout.button.submit is shown in place of its text');
  });

  it('reports each loader that is still there after the page settled', async () => {
    expect(await found('trigger-stuck-loading')).toEqual([
      ['stuck-loading', '#busy'],
      ['stuck-loading', '#bar'],
      ['stuck-loading', 'div.spinner:nth-of-type(3)'],
      ['stuck-loading', '#words'],
      ['stuck-loading', '#over'],
    ]);
  });

  it('reports a loader that a reader sees although a see-through layer, a link or a box it stands outside of is over or round it', async () => {
    expect((await found('trigger-stuck-in-sight')).map(([, target]) => target)).toEqual(['#dimmed', '#under-link', '#fixed', '#absolute', '#inert', '#sideways', '#contents', '#partly']);
  });

  it('reports a loader once, not for each of its parts', async () => {
    expect(await found('trigger-stuck-nested')).toEqual([['stuck-loading', '#box']]);
  });

  it.each(['clean-raw-value', 'clean-docs', 'clean-placeholder-text', 'clean-lorem-page', 'clean-translation-key', 'clean-stuck-loading', 'clean-stuck-out-of-sight'])('says nothing of %s', async (page) => {
    expect(await found(page)).toEqual([]);
  });

  it('says nothing of a loader that is gone at the second look', async () => {
    expect(await found('clean-stuck-finishes')).toEqual([]);
  });

  it('says nothing of a loader while a call of the page is still on the way', async () => {
    expect(await found('clean-stuck-pending')).toEqual([]);
  });

  it('keeps what a spec ignores, as suppressed', async () => {
    const findings = await run('trigger-translation-key', { checksConfig: { content: { ignore: [{ pattern: 'h1', reason: 'known' }] } } });
    expect(findings.map((f) => [f.target.split(':')[1], f.suppressedBy?.reason])).toEqual([
      ['account.settings.title', 'known'],
      ['checkout.button.submit', undefined],
      ['errors.form.required_field', undefined],
    ]);
  });
});
