/**
 * The `page-basics` check reading real pages: what each lacks, on a public name and on this machine. The rules themselves, and
 * what the run as a whole says, are covered by `page-basics-rules.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LinkStatus, LinkStatusCache } from '@smokejumper/core';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { respond } from '../../../test/helpers/static-server';
import { pageBasics } from '../src/index';
import { createEnv, pagesDir, type Env } from './helpers';

const HOST = 'shop.example.com';
/** What a probe for `/favicon.ico` is told, and what it was asked for. */
const probe = (answer: Partial<LinkStatus>): LinkStatusCache & { asked: string[] } => {
  const asked: string[] = [];
  return { asked, check: async (url) => (asked.push(url), { status: 404, method: 'GET', ...answer }) };
};

describe('page-basics check', () => {
  let env: Env;
  beforeAll(async () => {
    const complete = await readFile(join(pagesDir, 'page-basics', 'trigger-bare.html'), 'utf8');
    env = await createEnv({
      routes: {
        '/noindex-header': (req, res) => {
          res.setHeader('x-robots-tag', 'noindex');
          return respond.html(complete)(req, res);
        },
        '/old': respond.redirect('/page-basics/clean-complete.html'),
        '/gone': respond.html(complete, 404),
        '/data': respond.json(200, { title: '' }),
      },
    });
  });
  afterAll(() => env.close());

  const run = async (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => {
    const r = await env.run({ path, checks: [pageBasics], publicHost: HOST, links: probe({}), ...extra });
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
    return r.findings;
  };
  const rules = async (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => (await run(path, extra)).map((f) => f.details?.['ruleId']);

  it('says nothing of a public page that has everything', async () => {
    expect(await rules('/page-basics/clean-complete.html')).toEqual([]);
  });

  it('takes the description a page gives for shared links for its description', async () => {
    expect(await rules('/page-basics/clean-social-description.html')).toEqual([]);
  });

  it('hands over the title of a page for the rule on shared titles, and none for one that was sent on to another', async () => {
    const facts = async (path: string) => (await env.run({ path, checks: [pageBasics], publicHost: HOST, links: probe({}) })).runFacts ?? [];
    expect(await facts('/page-basics/clean-complete.html')).toEqual([expect.stringContaining('"title":')]);
    expect(await facts('/old')).toEqual([]);
  });

  it('reports what a bare public page lacks, one finding each, and never fails the run', async () => {
    const findings = await run('/page-basics/trigger-bare.html');
    expect(findings.map((f) => [f.checkId, f.target, f.severity, f.gating])).toEqual([
      ['page-basics', 'missing-title', 'medium', false],
      ['page-basics', 'missing-description', 'low', false],
      ['page-basics', 'missing-lang', 'low', false],
      ['page-basics', 'missing-icon', 'low', false],
      ['page-basics', 'missing-link-preview', 'low', false],
    ]);
  });

  it('takes an empty value for none', async () => {
    expect(await rules('/page-basics/trigger-empty-values.html')).toEqual(['missing-description', 'missing-link-preview']);
  });

  it('asks for /favicon.ico when the page links no icon, and takes a picture there for one', async () => {
    const picture = probe({ status: 200, contentType: 'image/x-icon' });
    expect(await rules('/page-basics/no-icon-link.html', { links: picture })).toEqual([]);
    expect(picture.asked).toEqual([`http://${HOST}/favicon.ico`]);
    expect(await rules('/page-basics/no-icon-link.html', { links: probe({ status: 200, contentType: 'text/html' }) })).toEqual(['missing-icon']);
  });

  it.each(['/page-basics/clean-noindex.html', '/noindex-header'])('asks %s, which is not to be indexed, for a title and a language only', async (path) => {
    expect((await rules(path)).filter((rule) => rule !== 'missing-title' && rule !== 'missing-lang')).toEqual([]);
  });

  it('asks a page on this machine for a title and a language only, and probes nothing', async () => {
    const links = probe({});
    expect(await rules('/page-basics/trigger-bare.html', { publicHost: undefined, links })).toEqual(['missing-title', 'missing-lang']);
    expect(links.asked).toEqual([]);
  });

  it.each(['/gone', '/data'])('says nothing of %s, which is no page', async (path) => {
    expect(await rules(path)).toEqual([]);
  });

  it('keeps what a spec ignores, as suppressed', async () => {
    const findings = await run('/page-basics/trigger-bare.html', { checksConfig: { 'page-basics': { ignore: [{ pattern: 'missing-icon', reason: 'later' }] } } });
    expect(findings.filter((f) => f.suppressedBy).map((f) => [f.target, f.suppressedBy?.reason])).toEqual([['missing-icon', 'later']]);
  });
});
