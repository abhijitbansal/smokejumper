import { ReportSchema } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { dataValues, textOf } from './helpers';
import {
  bigConfig, bigFiles, COMMIT, defaultsOnly, exampleReport, fullReport, gitOf, hostileGitStatus, hostileReport, HOSTILE, longName, setupReport, taskBReport, v03Report,
} from './run-setup-fixture';

/** The open fold, tags and all: from its opening tag to the printed copy. */
function foldOf(html: string): string {
  const start = html.indexOf('<details class="run-setup"');
  const end = html.indexOf('<div class="rs-print"');
  expect(start, 'the page has the fold').toBeGreaterThan(-1);
  return html.slice(start, end);
}
/** The printed copy of the body, up to the tab strip. */
const printOf = (html: string): string => html.slice(html.indexOf('<div class="rs-print"'), html.indexOf('<nav class="tabs"'));
/** One `<section data-rs="...">` of the fold, as written. */
function section(html: string, name: string): string {
  const hit = new RegExp(`<section data-rs="${name}">([\\s\\S]*?)</section>`).exec(foldOf(html));
  expect(hit, `the fold has a ${name} section`).not.toBeNull();
  return hit![1]!;
}
/** `HOSTILE` as the page writes it into an attribute or a text. */
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;amp;&lt;script&gt;alert(2)&lt;/script&gt;';
const rows = (html: string, name: string): string[] => [...html.matchAll(new RegExp(`<li ${name}="[\\s\\S]*?</li>`, 'g'))].map((m) => m[0]);

describe('the real shapes of the setup fixtures', () => {
  it.each([['the example', exampleReport()], ['the full one', fullReport()], ['a run with no config file', setupReport({ config: defaultsOnly() })]] as const)('%s parses with the report schema', (_name, report) => {
    expect(() => ReportSchema.parse(report)).not.toThrow();
  });
});

describe('a report as the capture of task B writes it', () => {
  const html = renderHtml(taskBReport());
  it('parses with the report schema', () => {
    expect(() => ReportSchema.parse(taskBReport())).not.toThrow();
  });

  it('counts the 8 settings in the state changed, and not the 6 that are set (baseURL, concurrency, auth, headers, credentials, pricing)', () => {
    const line = textOf(/<span class="rs-line"[^>]*>([\s\S]*?)<\/span>/.exec(html)![1]!);
    expect(line).toBe('Run setup: 8 settings changed · 80d2c7c, 4 files not committed · smokejumper.config.mjs · crawl nightly/shop-42');
    const config = section(html, 'config');
    expect(dataValues(config, 'state').filter((s) => s === 'changed')).toHaveLength(8);
    expect(dataValues(config, 'state').filter((s) => s === 'set')).toHaveLength(6);
  });

  it('shows the masks, the cut note and the words that stand for a value exactly as written, once each in the fold', () => {
    const text = textOf(foldOf(html));
    expect(text).toContain('feature/REDACTED-ghp_…REDACTED');
    expect(text).toContain('…[+208 characters #242fb6e0]');
    expect(text).toContain('http.credentials set set'); // the key, the state word and the value word
    expect(text).toContain('baseline.file changed outside the project');
    expect(text).toContain('--config set');
    expect(dataValues(section(html, 'env'), 'part')).toEqual(['run-setup-env']);
    expect(textOf(section(html, 'env'))).toContain('SMOKEJUMPER_HEADERS SMOKEJUMPER_API_KEY PREVIEW_URL');
  });
});

describe('the git status of the open Run setup', () => {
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
    const none = section(renderHtml(exampleReport()), 'git');
    expect(none).not.toContain('run-setup-more');
  });

  it('says "and N more, not listed" and names no file when every file is outside the folder of the config (S8)', () => {
    const more = section(renderHtml(setupReport({ git: gitOf({ files: [], moreFiles: 3, changedFiles: 3 }) })), 'git');
    expect(rows(more, 'data-status')).toHaveLength(0);
    expect(textOf(/<li data-part="run-setup-more">[\s\S]*?<\/li>/.exec(more)![0])).toBe('and 3 more, not listed');
    expect(textOf(more)).not.toContain('not which');
  });

  it('keeps the whole of a 200-character name, for each of 30 files', () => {
    const html = renderHtml(fullReport());
    const git = section(html, 'git');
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

describe('the config of the open Run setup', () => {
  it('lists the settings that differ first, each with its state as a word, and the others in a second closed fold', () => {
    const config = section(renderHtml(exampleReport()), 'config');
    const fold = /<details class="rs-defaults"[^>]*>([\s\S]*?)<\/details>/.exec(config)![0];
    const before = config.slice(0, config.indexOf('<details class="rs-defaults"'));
    expect(dataValues(before, 'setting')).toEqual(['viewports', 'crawl.maxPages', 'http.headers']);
    expect(rows(before, 'data-setting').map(textOf)).toEqual(['viewports changed [390,1280]', 'crawl.maxPages changed 12', 'http.headers set ["x-preview-token"]']);
    expect(dataValues(fold, 'state')).toEqual(Array(8).fill('default')); // the fixture has 3 settings that differ and 8 that do not
    expect(textOf(fold.slice(0, fold.indexOf('</summary>')))).toBe(COPY.setup.defaultsFold(8));
    expect(/<details class="rs-defaults"[^>]*\sopen/.test(config)).toBe(false);
    expect(textOf(config)).toContain(COPY.setup.differHeading(3));
  });

  it('names the config file, or says that there was none', () => {
    expect(section(renderHtml(exampleReport()), 'config')).toContain('<dt>Config file</dt><dd><code>smokejumper.config.mts</code></dd>');
    const none = textOf(section(renderHtml(setupReport({ config: defaultsOnly() })), 'config'));
    expect(none).toContain(`Config file ${COPY.setup.noConfigFile}`);
    expect(none).toContain(COPY.setup.nothingDiffers);
    // a crawl of another site stores no file name on purpose and may differ from its defaults: the words must be true for both
    expect(none).toContain('Config file No config file is named in this report.');
    expect(none).not.toContain('every setting is its default');
  });

  it('heads the first list with words that are true for a setting that is set and for one that is not at its default', () => {
    const config = textOf(section(renderHtml(exampleReport()), 'config'));
    expect(config).toContain('Settings with no fixed default, or not at the default (3)');
    expect(config).not.toContain('set in the config'); // concurrency is `set` with the machine\'s own value: nobody set it in the config
    expect(config).not.toContain('differ from the default');
  });

  it('holds all 200 settings once, and counts the ones that differ', () => {
    const config = section(renderHtml(fullReport()), 'config');
    const wanted = bigConfig().settings;
    expect(dataValues(config, 'setting')).toEqual([...wanted.filter((s) => s.state !== 'default'), ...wanted.filter((s) => s.state === 'default')].map((s) => s.key));
    expect(wanted).toHaveLength(200); // control: the fixture is at the bound; 47 differ, counted by hand (40 changed, and 7 set, since 115 is a multiple of 5)
    expect(textOf(config)).toContain(COPY.setup.differHeading(47));
    expect(textOf(config)).toContain(COPY.setup.defaultsFold(153));
  });

  it('lists the flags and the names of the variables, and says when there are none', () => {
    const html = renderHtml(exampleReport());
    expect(textOf(section(html, 'flags'))).toBe('Flags --max-pages 12 --quiet true');
    expect(textOf(section(html, 'env'))).toBe('Environment variables SMOKEJUMPER_HEADERS CI');
    const empty = renderHtml(setupReport({ config: defaultsOnly() }));
    expect(textOf(section(empty, 'flags'))).toContain(COPY.setup.flagsNone);
    expect(textOf(section(empty, 'env'))).toContain(COPY.setup.envNone);
  });

  it('writes a flag with no value as its name alone, and a setting with no value as "empty"', () => {
    const config = { ...defaultsOnly(), file: 'a.mts', flags: [{ name: '--dev-server', value: '' }], settings: [{ key: 'app.version', value: '', state: 'set' as const }] };
    const html = renderHtml(setupReport({ config }));
    expect(textOf(section(html, 'flags'))).toBe('Flags --dev-server');
    expect(rows(section(html, 'config'), 'data-setting').map(textOf)).toEqual([`app.version set ${COPY.setup.emptyValue}`]);
  });

  it('says that a report of 0.3 holds no record of the config, and has no flags or variables section', () => {
    const html = renderHtml(v03Report());
    expect(textOf(section(html, 'config'))).toContain(COPY.setup.noRecord);
    expect(foldOf(html)).not.toContain('data-rs="flags"');
    expect(foldOf(html)).not.toContain('data-rs="env"');
  });
});

describe('the size of the Run setup', () => {
  it('stays small with every list at its bound: 200 settings, 100 flags, 100 variables, 30 files of 200 characters', () => {
    const html = renderHtml(fullReport());
    const fold = foldOf(html);
    const bytes = Buffer.byteLength(fold + printOf(html));
    expect(bytes).toBeLessThan(120_000); // measured 103,470 bytes for both copies (2026-12-21); the page is one offline file and a 300-route crawl is far larger
  });
});

describe('the Run setup holds only text, and it is open in print', () => {
  it('writes the text of every field of a hostile report as text, in the fold and in its printed copy', () => {
    const html = renderHtml(hostileReport());
    for (const part of [foldOf(html), printOf(html)]) {
      expect(part).not.toContain('<img');
      expect(part).not.toContain('<script');
      expect(part).not.toContain('onerror=alert(1)>');
      expect(textOf(part)).toContain(HOSTILE);
    }
    // the attributes the page writes from a key, a flag and a status stay inside their quotes
    expect(dataValues(foldOf(html), 'setting')).toEqual([`${ESCAPED}.key`, `set.${ESCAPED}`, `other.${ESCAPED}`]);
  });

  it('writes a status that no git gives as text', () => {
    const html = renderHtml(setupReport({ git: gitOf({ files: [{ status: hostileGitStatus, path: 'p' }] }) }));
    expect(foldOf(html)).toContain('data-status="&lt;b"');
    expect(foldOf(html)).not.toContain('data-status="<b"');
  });

  it('prints the same body open: the run, the git status, the settings that differ, the flags and the variables, and the summary of the closed fold of defaults', () => {
    const html = renderHtml(exampleReport());
    const printed = printOf(html);
    const body = foldOf(html);
    for (const section of ['git', 'config', 'flags', 'env']) expect(printed, section).toContain(`<section data-rs="${section}">`);
    expect(dataValues(printed, 'setting')).toEqual(['viewports', 'crawl.maxPages', 'http.headers']);
    expect(dataValues(printed, 'status')).toEqual(dataValues(body, 'status'));
    expect(textOf(printed)).toContain(COPY.setup.defaultsFold(8)); // a closed fold prints its summary only, so the printed copy holds no rows of it
    expect(printed).not.toContain('data-state="default"');
    expect(dataValues(body, 'state')).toContain('default'); // control: the fold on the screen does hold them
    expect(printed).not.toContain('<summary title');
  });

  it('is a plain details element: it does not wait for the script to be there', () => {
    const fold = foldOf(renderHtml(exampleReport()));
    expect(fold.startsWith('<details class="run-setup" data-part="run-setup" id="run-setup"><summary title="')).toBe(true);
    expect(fold).not.toContain('hidden');
  });
});
