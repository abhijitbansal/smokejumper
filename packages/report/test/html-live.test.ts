/** The live page of `report --live`, and what it must not change of `report.html` on disk (D413). */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { renderHtml, renderLiveHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { memberOn, membersReport } from './members-shared';
import { fullCompare, pageReport } from './compare-fixture';
import { textOf } from './helpers';

const report = membersReport([memberOn('a'), memberOn('b')]);
const TOKEN = 'T'.repeat(43);

const policyOf = (html: string): string => (/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] ?? '').replace(/&#39;/g, "'");
/** The inline scripts that run (a data block has a type). */
const scriptsOf = (html: string): string[] => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] as string);
const hashOf = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

describe('report.html on disk', () => {
  const html = renderHtml(report);

  it('keeps its policy, with no connection anywhere', () => {
    const [script] = scriptsOf(html);
    expect(policyOf(html)).toBe(`default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src ${hashOf(script as string)}; base-uri 'none'; form-action 'none'`);
  });

  it('holds no token, no live script and no request', () => {
    expect([html.includes('sj-live'), html.includes('fetch('), html.includes('X-Smokejumper-Token'), html.includes('api/ignores'), html.includes('connect-src')]).toEqual([false, false, false, false, false]);
  });

  it('says in its Ignore bar how to save from the page', () => {
    expect(textOf(html)).toContain(COPY.live.hint);
    expect(COPY.live.hint).toContain('smokejumper report --live');
  });
});

describe('the live page', () => {
  const live = renderLiveHtml(report, {}, TOKEN);

  it('allows its own script by hash and a connection to itself, and nothing else new', () => {
    const [script] = scriptsOf(live.html);
    expect(live.policy).toBe(`default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src ${hashOf(script as string)}; base-uri 'none'; form-action 'none'; connect-src 'self'`);
    expect(policyOf(live.html)).toBe(live.policy);
  });

  it('has one script, which parses, and the token in a data block only', () => {
    const scripts = scriptsOf(live.html);
    expect(scripts).toHaveLength(1);
    expect(() => new Function(scripts[0] as string)).not.toThrow();
    expect(live.html.split(TOKEN)).toHaveLength(2);
    expect(live.html).toContain(`<script type="application/json" id="sj-live">{"token":"${TOKEN}"}</script>`);
  });

  it('is the page on disk with only the live parts added', () => {
    const disk = renderHtml(report);
    const without = (html: string): string => html
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
      .replace(/<script>[\s\S]*?<\/script>/, '')
      .replace(/<style data-live>[\s\S]*?<\/style>\n<script type="application\/json" id="sj-live">[\s\S]*?<\/script>\n/, '');
    expect(without(live.html)).toBe(without(disk));
  });

  it('keeps the chart script and its hash on a page that draws a comparison', () => {
    const extras = { compare: fullCompare() };
    const page = renderLiveHtml(pageReport(), extras, TOKEN);
    const scripts = scriptsOf(page.html);
    expect(scripts).toHaveLength(2);
    expect(page.policy).toContain(`script-src ${hashOf(scripts[0] as string)} ${hashOf(scripts[1] as string)};`);
    expect(policyOf(page.html)).toBe(page.policy);
    expect(policyOf(renderHtml(pageReport(), extras))).not.toContain('connect-src');
  });

  it('is not confused by a report that holds the texts it looks for', () => {
    const hostile = membersReport([memberOn('a', { message: '</head></script><script>alert(1)</script>', route: '/</head>' })]);
    const page = renderLiveHtml(hostile, {}, TOKEN);
    expect(scriptsOf(page.html)).toHaveLength(1);
    expect(page.html.indexOf('id="sj-live"')).toBeLessThan(page.html.indexOf('<body>'));
  });
});
