import { ReportSchema, type Report, type RunConfig } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { dataValues, textOf } from './helpers';
import {
  bigConfig, bigFiles, COMMIT, defaultsOnly, exampleReport, fullReport, gitOf, hostileGitStatus, hostileReport, HOSTILE, longName, setupReport, taskBReport, v03Report,
} from './run-setup-fixture';

/** The expander, tags and all: from its opening tag to the printed copy. */
function foldOf(html: string): string {
  const start = html.indexOf('<details class="rs-all"');
  const end = html.indexOf('<div class="rs-print"');
  expect(start, 'the page has the expander').toBeGreaterThan(-1);
  return html.slice(start, end);
}
/** The printed copy of the body: from its start to the next block of the Overview. */
const printOf = (html: string): string => html.slice(html.indexOf('<div class="rs-print"'), html.indexOf('<div data-part="ai-status">'));
/** One `<section data-rs="...">` of the expander, as written. */
function section(html: string, name: string): string {
  const hit = new RegExp(`<section data-rs="${name}">([\\s\\S]*?)</section>`).exec(foldOf(html));
  expect(hit, `the expander has a ${name} section`).not.toBeNull();
  return hit![1]!;
}
/** The whole `<li data-setting="key">`, its own lists included. */
function settingRow(html: string, key: string): string {
  const start = html.indexOf(`<li data-setting="${key}"`);
  expect(start, `a row for ${key}`).toBeGreaterThan(-1);
  const tags = /<li\b|<\/li>/g;
  tags.lastIndex = start;
  let depth = 0;
  for (let hit = tags.exec(html); hit !== null; hit = tags.exec(html)) {
    depth += hit[0] === '</li>' ? -1 : 1;
    if (depth === 0) return html.slice(start, hit.index + hit[0].length);
  }
  throw new Error(`the row of ${key} does not end`);
}
const part = (row: string, cls: string, tag = 'span'): string | undefined => {
  const hit = new RegExp(`<${tag} class="${cls}">([\\s\\S]*?)</${tag}>`).exec(row);
  return hit === null ? undefined : textOf(hit[1]!);
};
/** The group headings of the settings and the keys under each, in page order. */
function groupsOf(html: string): Array<[string, string[]]> {
  return section(html, 'config')
    .split('<div class="rs-group"')
    .slice(1)
    .map((chunk) => [textOf(/<h4>([\s\S]*?)<\/h4>/.exec(chunk)![1]!), dataValues(chunk, 'setting')]);
}
const configWith = (settings: RunConfig['settings']): RunConfig => ({ file: 'a.mts', settings, flags: [], env: [] });
const oneSetting = (key: string, value: string, over: Partial<RunConfig['settings'][number]> = {}): string =>
  settingRow(foldOf(renderHtml(setupReport({ config: configWith([{ key, value, state: 'default', ...over }]) }))), key);
/** `HOSTILE` as the page writes it into an attribute or a text. */
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;amp;&lt;script&gt;alert(2)&lt;/script&gt;';
const rows = (html: string, name: string): string[] => [...html.matchAll(new RegExp(`<li ${name}="[\\s\\S]*?</li>`, 'g'))].map((m) => m[0]);

describe('the real shapes of the setup fixtures', () => {
  it.each([['the example', exampleReport()], ['the full one', fullReport()], ['a run with no config file', setupReport({ config: defaultsOnly() })]] as const)('%s parses with the report schema, which drops nothing of it', (_name, report) => {
    expect(ReportSchema.parse(report)).toEqual(report);
  });
});

describe('the summary of the expander', () => {
  const summaryOf = (r: Report): string => textOf(/<summary>[\s\S]*?<\/summary>/.exec(foldOf(renderHtml(r)))![0]);
  it('says how many settings open, or that the rest opens for a report with no config', () => {
    expect(summaryOf(exampleReport())).toBe(COPY.setup.allSummary(11));
    expect(summaryOf(setupReport({ config: configWith([{ key: 'viewports', value: '[1]', state: 'changed' }]) }))).toBe(COPY.setup.allSummary(1));
    expect(summaryOf(v03Report())).toBe(COPY.setup.allSummary(0));
  });
});

describe('the settings, grouped', () => {
  it('puts each setting under the heading of its section, with the changed and set ones first in their group', () => {
    expect(groupsOf(renderHtml(exampleReport()))).toEqual([
      ['Pages and screens', ['viewports', 'crawl.maxPages', 'crawl.exclude', 'capture.fullPage']],
      ['Checks', ['checks.security.rules.secret-in-url']],
      ['Speed limits', ['perf.heavyPageKb', 'perf.slowApiMs']],
      ['Sign-in and access', ['http.headers', 'loginPaths']],
      ['Run', ['budget.maxMinutes']],
      ['Other', ['judge']], // a key this version of the tool does not know is kept, under Other
    ]);
  });

  it('orders changed before set before default inside a group, keeping the order of the report within each', () => {
    const config = configWith([
      { key: 'crawl.sameOrigin', value: 'true', state: 'default' },
      { key: 'framework', value: '"next"', state: 'set' },
      { key: 'viewports', value: '[390]', state: 'changed' },
      { key: 'exclude', value: '[]', state: 'default' },
      { key: 'crawl.maxPages', value: '3', state: 'changed' },
    ]);
    expect(groupsOf(renderHtml(setupReport({ config })))).toEqual([['Pages and screens', ['viewports', 'crawl.maxPages', 'framework', 'crawl.sameOrigin', 'exclude']]]);
  });

  it('marks each row by its state in words', () => {
    const config = section(renderHtml(exampleReport()), 'config');
    expect(part(settingRow(config, 'viewports'), 'rs-tag')).toBe('changed');
    expect(part(settingRow(config, 'http.headers'), 'rs-tag')).toBe('set');
    expect(part(settingRow(config, 'perf.slowApiMs'), 'rs-tag')).toBe('default');
    expect(textOf(config)).toContain(COPY.setup.stateKey);
  });

  it('holds all 200 settings once', () => {
    const config = section(renderHtml(fullReport()), 'config');
    expect(dataValues(config, 'setting').sort()).toEqual(bigConfig().settings.map((s) => s.key).sort());
  });

  it('counts the 8 settings in the state changed and the 6 set ones as capture writes them', () => {
    const config = section(renderHtml(taskBReport()), 'config');
    expect(dataValues(config, 'state').filter((s) => s === 'changed')).toHaveLength(8);
    expect(dataValues(config, 'state').filter((s) => s === 'set')).toHaveLength(6);
  });
});

describe('a value a reader can read', () => {
  it.each([
    ['model.judge', '"advisory"', 'advisory'],
    ['capture.fullPage', 'true', 'on'],
    ['lighthouse.enabled', 'false', 'off'],
    ['perf.heavyPageKb', '3072', '3072 KB'],
    ['perf.slowApiMs', '1000', '1000 ms'],
    ['budget.maxMinutes', '10', '10 minutes'],
    ['budget.maxUsdPerRun', '0.5', '0.5 US dollars'],
    ['perf.unusedJsPercent', '40', '40 %'],
    ['crawl.maxPages', '50', '50 pages'],
    ['crawl.exclude', '[]', 'none'],
    ['model.pricing', 'set', 'set'],
    ['cache.dir', 'outside the project', 'outside the project'],
    ['crawl.exclude', '2 entries', '2 entries'],
    ['model.baseURL', 'https://models.example.test', 'https://models.example.test'],
    ['app.version', '', COPY.setup.emptyValue],
    ['crawl.exclude', '["/a","/b…[+9 characters #12345678]', '["/a","/b…[+9 characters #12345678]'],
  ])('writes %s %s as "%s"', (key, value, readable) => {
    expect(part(oneSetting(key, value), 'rs-read')).toBe(readable);
  });

  it('writes a list as a list, and a list of objects entry by entry', () => {
    const list = oneSetting('loginPaths', '["/login","/signin"]');
    expect([...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]!))).toEqual(['/login', '/signin']);
    const screens = oneSetting('viewports', '["phone",{"name":"wide","width":1600,"ratio":"16:9"}]');
    expect([...screens.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]!))).toEqual(['phone', 'name: wide, width: 1600, ratio: 16:9']);
  });

  it.each([
    ['capture.fullPage', 'true', 'true'],
    ['loginPaths', '["/login"]', '["/login"]'],
    ['perf.heavyPageKb', '3072', undefined],
    ['model.judge', '"off"', undefined],
  ])('keeps the raw text of %s %s in sight only when the readable form drops it', (key, value, raw) => {
    expect(part(oneSetting(key, value), 'rs-raw', 'code')).toBe(raw);
  });
});

describe('the default beside a changed setting', () => {
  it('is shown, read the same way as the value', () => {
    const config = section(renderHtml(exampleReport()), 'config');
    expect(part(settingRow(config, 'crawl.maxPages'), 'rs-def')).toBe('Default: 50 pages');
    expect(part(settingRow(config, 'viewports'), 'rs-def')).toBe('Default: 375 768 1440');
  });

  it('is said to be not recorded for a changed setting of a report that stored none', () => {
    expect(part(oneSetting('crawl.maxPages', '12', { state: 'changed' }), 'rs-def')).toBe(COPY.setup.defaultNotRecorded);
  });

  it('is not written for a setting that is not changed, whatever the report holds', () => {
    expect(part(oneSetting('crawl.maxPages', '50', { state: 'default', default: '50' }), 'rs-def')).toBeUndefined();
    expect(part(oneSetting('concurrency', '8', { state: 'set' }), 'rs-def')).toBeUndefined();
  });
});

describe('the one-line description of a setting', () => {
  const report = setupReport({ config: configWith([{ key: 'viewports', value: '[390]', state: 'changed' }, { key: 'constructor', value: '1', state: 'default' }]) });

  it('is written when the render is given it, as text', () => {
    const html = renderHtml(report, { settingDocs: { viewports: `Screens <b>&</b>` } });
    expect(part(settingRow(foldOf(html), 'viewports'), 'rs-doc', 'p')).toBe('Screens <b>&</b>');
    expect(foldOf(html)).not.toContain('<b>&');
  });

  it('is left out with no descriptions, and for a key they do not hold (a key such as constructor included)', () => {
    expect(foldOf(renderHtml(report))).not.toContain('rs-doc');
    const html = renderHtml(report, { settingDocs: { viewports: 'x' } });
    expect(part(settingRow(foldOf(html), 'constructor'), 'rs-doc', 'p')).toBeUndefined();
  });
});

describe('the git status of the expander', () => {
  it('shows the whole commit, the branch and the sentence of the dirty tree, then each file with its status and a word', () => {
    const git = section(renderHtml(exampleReport()), 'git');
    expect(textOf(git)).toContain(`Commit ${COMMIT} Branch feat/checkout-12 Uncommitted changes ${COPY.run.dirty(2)}`);
    expect(dataValues(git, 'status')).toEqual([' M', '??']);
    expect(rows(git, 'data-status').map(textOf)).toEqual(['M modified src/cart.ts', '?? untracked notes/todo.md']);
  });

  it.each([
    [' M', 'modified'], ['M ', 'modified'], ['MM', 'modified'], ['A ', 'added'], ['AM', 'added'], [' D', 'deleted'], ['D ', 'deleted'], ['R ', 'renamed'],
    ['C ', 'copied'], ['??', 'untracked'], [' T', 'type changed'], ['UU', 'conflict'], ['AA', 'conflict'], ['DD', 'conflict'], ['AU', 'conflict'], ['!!', 'ignored'],
    [hostileGitStatus, 'unknown status'],
  ])('says "%s" is %s', (status, word) => {
    const report = setupReport({ git: gitOf({ files: [{ status, path: 'a.ts' }] }) });
    const [only] = rows(section(renderHtml(report), 'git'), 'data-status');
    expect(dataValues(only!, 'status')).toEqual([status.replace('<', '&lt;')]); // both characters are kept, a space included: the style shows them as they are
    expect(textOf(only!)).toBe(`${status.trim()} ${word} a.ts`);
  });

  it('writes "and N more" after the files when the report has more, and nothing when it has none', () => {
    const { files, moreFiles } = bigFiles();
    const more = section(renderHtml(setupReport({ git: gitOf({ files, moreFiles, changedFiles: 442 }) })), 'git');
    expect(rows(more, 'data-status')).toHaveLength(30);
    expect(textOf(/<li data-part="run-setup-more">[\s\S]*?<\/li>/.exec(more)![0])).toBe('and 412 more, not listed');
    expect(section(renderHtml(exampleReport()), 'git')).not.toContain('run-setup-more');
  });

  it.each([[3, '3 files, none listed by name'], [1, '1 file, not listed by name']])('says how many and names no file when every one of %i is outside the folder of the config (S8): "and more" would follow nothing', (count, sentence) => {
    const more = section(renderHtml(setupReport({ git: gitOf({ files: [], moreFiles: count, changedFiles: count }) })), 'git');
    expect(rows(more, 'data-status')).toHaveLength(0);
    expect(textOf(/<li data-part="run-setup-more">[\s\S]*?<\/li>/.exec(more)![0])).toBe(sentence);
    expect(textOf(more)).not.toContain('not which');
  });

  it('keeps the whole of a 200-character name, for each of 30 files', () => {
    const git = section(renderHtml(fullReport()), 'git');
    for (let i = 0; i < 30; i++) expect(git, `file ${i}`).toContain(`<code class="rs-path">${longName(i)}</code>`);
    expect(longName(7)).toHaveLength(200);
  });

  it('says that the names were not recorded for a report of 0.3, which holds a count only', () => {
    const git = section(renderHtml(v03Report()), 'git');
    expect(textOf(git)).toContain(COPY.run.dirty(3));
    expect(textOf(git)).toContain(COPY.setup.filesNotRecorded);
    expect(git).not.toContain('rs-files');
  });

  it.each([
    ['a clean tree', gitOf({ dirty: false, changedFiles: 0, files: undefined }), COPY.setup.clean],
    ['changes that were not read', gitOf({ dirty: null, changedFiles: null, files: undefined }), COPY.run.dirtyUnknown(undefined)],
  ])('says %s in a sentence and lists no file', (_name, git, sentence) => {
    const text = textOf(section(renderHtml(setupReport({ git })), 'git'));
    expect(text).toContain(`Uncommitted changes ${sentence}`);
    expect(text).not.toContain(COPY.setup.filesNotRecorded);
  });

  it('gives the reason of a run that was not in a repository, and says nothing of git for a report that has none', () => {
    expect(textOf(section(renderHtml(setupReport({ git: null, gitReason: 'not-a-repo' })), 'git'))).toContain(COPY.run.gitUnknown('not-a-repo'));
    expect(textOf(section(renderHtml(setupReport()), 'git'))).toContain(COPY.setup.gitNone);
  });

  it('says how many git-lfs files were not compared, and says nothing of them when there were none', () => {
    const lfs = textOf(section(renderHtml(setupReport({ git: gitOf({ notCompared: 2 }) })), 'git'));
    expect(lfs).toContain(`Not compared ${COPY.run.notCompared(2)}`);
    expect(textOf(section(renderHtml(exampleReport()), 'git'))).not.toContain('Not compared');
  });

  it('names a detached head', () => {
    expect(textOf(section(renderHtml(setupReport({ git: gitOf({ branch: null }) })), 'git'))).toContain(`Branch ${COPY.setup.detached}`);
  });
});

describe('the rest of the expander', () => {
  it('lists the flags and the names of the variables, and says when there are none', () => {
    const html = renderHtml(exampleReport());
    expect(textOf(section(html, 'flags'))).toBe('Flags --max-pages 12 --quiet true');
    expect(textOf(section(html, 'env'))).toBe('Environment variables SMOKEJUMPER_HEADERS CI');
    const empty = renderHtml(setupReport({ config: defaultsOnly() }));
    expect(textOf(section(empty, 'flags'))).toContain(COPY.setup.flagsNone);
    expect(textOf(section(empty, 'env'))).toContain(COPY.setup.envNone);
  });

  it('comes in the order settings, routes left out, flags, variables, git', () => {
    const base = exampleReport();
    const html = renderHtml({ ...base, run: { ...base.run, excluded: { patterns: ['/admin/**'], paths: ['/admin/a'], more: 4 } } });
    expect(dataValues(foldOf(html), 'rs')).toEqual(['config', 'excluded', 'flags', 'env', 'git']);
    expect(textOf(section(html, 'excluded'))).toBe(`${COPY.setup.heading.excluded} ${COPY.setup.excludedPatterns} /admin/** ${COPY.setup.excludedPaths} /admin/a ${COPY.setup.more(4)}`);
  });

  it('counts the links left out by their query, with no pattern or path when nothing else was left out', () => {
    const base = exampleReport();
    const html = renderHtml({ ...base, run: { ...base.run, excluded: { patterns: [], paths: [], more: 0, byQuery: 3 } } });
    expect(textOf(section(html, 'excluded'))).toBe(`${COPY.setup.heading.excluded} 3 links left out by their query (crawl.excludeQuery)`);
  });

  it('has no section of routes left out for a report that records none', () => {
    expect(foldOf(renderHtml(exampleReport()))).not.toContain('data-rs="excluded"');
  });

  it('writes a flag with no value as its name alone', () => {
    const config = { ...defaultsOnly(), flags: [{ name: '--dev-server', value: '' }] };
    expect(textOf(section(renderHtml(setupReport({ config })), 'flags'))).toBe('Flags --dev-server');
  });

  it('says that a report of 0.3 holds no record of the config, and has no flags or variables section', () => {
    const html = renderHtml(v03Report());
    expect(textOf(section(html, 'config'))).toContain(COPY.setup.noRecord);
    expect(foldOf(html)).not.toContain('data-rs="flags"');
    expect(foldOf(html)).not.toContain('data-rs="env"');
  });

  it('shows the masks, the cut note and the words that stand for a value as written', () => {
    const text = textOf(foldOf(renderHtml(taskBReport())));
    for (const wanted of ['feature/REDACTED-ghp_…REDACTED', '…[+208 characters #242fb6e0]', 'outside the project', '--config set']) expect(text, wanted).toContain(wanted);
    expect(textOf(section(renderHtml(taskBReport()), 'env'))).toContain('SMOKEJUMPER_HEADERS SMOKEJUMPER_API_KEY PREVIEW_URL');
  });
});

describe('the size of the Run setup', () => {
  it('stays small with every list at its bound: 200 settings, 100 flags, 100 variables, 30 files of 200 characters', () => {
    const html = renderHtml(fullReport());
    expect(Buffer.byteLength(foldOf(html) + printOf(html))).toBeLessThan(120_000);
  });
});

describe('the expander holds only text, and it is open in print', () => {
  it('writes the text of every field of a hostile report as text, in the expander and in its printed copy', () => {
    const html = renderHtml(hostileReport());
    for (const block of [foldOf(html), printOf(html)]) {
      expect(block).not.toContain('<img');
      expect(block).not.toContain('<script');
      expect(block).not.toContain('onerror=alert(1)>');
      expect(textOf(block)).toContain(HOSTILE);
    }
    // the attributes the page writes from a key stay inside their quotes
    expect(dataValues(foldOf(html), 'setting').sort()).toEqual([`${ESCAPED}.key`, `other.${ESCAPED}`, `set.${ESCAPED}`].sort());
  });

  it('writes a status that no git gives as text', () => {
    const html = renderHtml(setupReport({ git: gitOf({ files: [{ status: hostileGitStatus, path: 'p' }] }) }));
    expect(foldOf(html)).toContain('data-status="&lt;b"');
    expect(foldOf(html)).not.toContain('data-status="<b"');
  });

  it('prints the same body: the settings that are not default, the count of the others, the flags, the variables and the git status', () => {
    const html = renderHtml(exampleReport());
    const printed = printOf(html);
    for (const name of ['config', 'flags', 'env', 'git']) expect(printed, name).toContain(`<section data-rs="${name}">`);
    expect(dataValues(printed, 'setting')).toEqual(['viewports', 'crawl.maxPages', 'http.headers']);
    expect(textOf(printed)).toContain(COPY.setup.atDefaultNotPrinted(8));
    expect(dataValues(printed, 'status')).toEqual(dataValues(foldOf(html), 'status'));
    expect(dataValues(foldOf(html), 'state')).toContain('default'); // control: the expander on the screen does hold them
  });

  it('gives the printed copy no id and no fact of its own', () => {
    const printed = printOf(renderHtml(fullReport()));
    expect(printed).not.toMatch(/\sid="/);
    expect(printed).not.toContain('data-fact=');
  });

  it('is a plain details element: it does not wait for the script to be there', () => {
    const fold = foldOf(renderHtml(exampleReport()));
    expect(fold.startsWith('<details class="rs-all" data-part="run-setup-all" id="run-setup"><summary>')).toBe(true);
    expect(fold).not.toContain('hidden');
  });
});
