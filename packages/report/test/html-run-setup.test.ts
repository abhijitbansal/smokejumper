import { ReportSchema, type Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { textOf } from './helpers';
import { defaultsOnly, EXAMPLE_LINE, exampleConfig, exampleReport, gitOf, hostileReport, HOSTILE, setupReport, v03Report } from './run-setup-fixture';

/** The decoded value of an attribute, as the browser reads it. */
const decode = (value: string): string => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** The summary of the setup fold: its title and the text of its one line. */
function summaryOf(html: string): { title: string | undefined; line: string } {
  const summary = /<details class="run-setup"[^>]*>\s*<summary([^>]*)>([\s\S]*?)<\/summary>/.exec(html);
  expect(summary, 'the page has a closed Run setup fold').not.toBeNull();
  const title = /\btitle="([^"]*)"/.exec(summary![1]!)?.[1];
  return { title: title === undefined ? undefined : decode(title), line: textOf(summary![2]!) };
}
const lineOf = (r: Report): string => summaryOf(renderHtml(r)).line;
/** The page from the end of the header to the tab strip: where the fold must stand. */
const underHeader = (html: string): string => html.slice(html.indexOf('</header>'), html.indexOf('<nav class="tabs"'));

describe('the fixtures are the real shapes of a report', () => {
  it.each([['the example', exampleReport()], ['a report of 0.3', v03Report()], ['the hostile one', hostileReport()]] as const)('%s parses with the report schema', (_name, report) => {
    expect(() => ReportSchema.parse(report)).not.toThrow();
  });
});

describe('the closed line of the Run setup', () => {
  it('is the design example for the design example run, and its title holds the same text', () => {
    const { title, line } = summaryOf(renderHtml(exampleReport()));
    expect(line).toBe(EXAMPLE_LINE);
    expect(title).toBe(EXAMPLE_LINE);
  });

  it('stands closed, right under the header and before the tab strip', () => {
    const html = renderHtml(exampleReport());
    expect(underHeader(html)).toMatch(/^<\/header>\s*<details class="run-setup" data-part="run-setup" id="run-setup">/);
    expect(/<details class="run-setup"[^>]*\sopen[\s>]/.test(html)).toBe(false);
  });

  it('holds only the command, the run reference and the git facts for a report of 0.3', () => {
    expect(lineOf(v03Report())).toBe('Run setup: 5aa3f21, 3 files not committed · crawl shop-42');
  });

  it('leaves out the git part when git was not read or is not known, and the config parts when the report has none', () => {
    expect(lineOf(setupReport())).toBe('Run setup: crawl shop-42');
    expect(lineOf(setupReport({ git: null, gitReason: 'not-a-repo' }))).toBe('Run setup: crawl shop-42');
    expect(lineOf(setupReport({ config: exampleConfig() }))).toBe('Run setup: 2 settings changed · smokejumper.config.mts · crawl shop-42');
  });

  it('puts the run reference last, so a cut at 390 px takes the reference and not the config or the git state', () => {
    const line = lineOf(setupReport({ runName: 'r'.repeat(120), config: exampleConfig(), git: gitOf() }));
    expect(line.indexOf('settings changed')).toBeLessThan(line.indexOf('5aa3f21'));
    expect(line.indexOf('5aa3f21')).toBeLessThan(line.indexOf('smokejumper.config.mts'));
    expect(line.indexOf('smokejumper.config.mts')).toBeLessThan(line.indexOf('crawl '));
    expect(line.endsWith(`crawl ${'r'.repeat(120)}/shop-42`)).toBe(true);
  });

  it.each([
    ['one file', gitOf({ changedFiles: 1 }), '5aa3f21, 1 file not committed'],
    ['a clean tree', gitOf({ dirty: false, changedFiles: 0, files: undefined }), '5aa3f21, clean'],
    ['changes that were not read', gitOf({ dirty: null, changedFiles: null, files: undefined }), '5aa3f21, changes not checked'],
  ])('says %s in the git part', (_name, git, part) => {
    expect(lineOf(setupReport({ git }))).toBe(`Run setup: ${part} · crawl shop-42`);
  });

  it('names no config file for a run that has none named, and counts no change for its defaults', () => {
    const line = lineOf(setupReport({ config: defaultsOnly() }));
    expect(line).toBe('Run setup: no setting changed · crawl shop-42');
    expect(line).not.toContain('no config file'); // the file is also left out on purpose, for a crawl of another site: say nothing false
  });

  it('counts only the settings in the state changed: a setting that is set (baseURL, concurrency) is not a change', () => {
    const config = exampleConfig();
    expect(config.settings.filter((s) => s.state === 'set')).toHaveLength(1); // control: the fixture has a `set` row
    expect(lineOf(setupReport({ config }))).toContain('2 settings changed');
    const fresh = { ...defaultsOnly(), settings: [{ key: 'baseURL', value: '"http://localhost:3100"', state: 'set' as const }, { key: 'concurrency', value: '4', state: 'set' as const }] };
    expect(lineOf(setupReport({ config: fresh }))).toBe('Run setup: no setting changed · crawl shop-42');
    const one = { ...fresh, settings: [{ key: 'viewports', value: '[390]', state: 'changed' as const }, ...fresh.settings] };
    expect(lineOf(setupReport({ config: one }))).toBe('Run setup: 1 setting changed · crawl shop-42');
  });

  it('names the run by its name and its id, and the command that made it', () => {
    expect(lineOf(setupReport({ runName: 'pr-42', id: '20261203-120000-abcd', command: 'baseline' }))).toBe('Run setup: baseline pr-42/20261203-120000-abcd');
  });

  it('writes every text of the line as text, in the line and in the title', () => {
    const html = renderHtml(hostileReport());
    const { title, line } = summaryOf(html);
    expect(line).toContain(HOSTILE);
    expect(title).toBe(line);
    expect(underHeader(html)).not.toContain('<img');
    expect(underHeader(html)).not.toContain('<script');
  });

  it('is the one place of the run reference and the command: the header no longer holds them', () => {
    const html = renderHtml(exampleReport());
    const header = /<header class="top">[\s\S]*?<\/header>/.exec(html)![0];
    expect(header).not.toContain('Run reference');
    expect(header).not.toContain('specimen');
    expect(underHeader(html)).toContain('<dt>Run reference</dt><dd><code>shop-42</code></dd>');
    expect(underHeader(html)).toContain('<dt>Command</dt><dd>crawl</dd>');
  });
});
