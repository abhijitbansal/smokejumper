import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { renderHtml, renderJson, sizeText, SHARE_COPY_LIMIT_BYTES } from '@smokejumper/report';
import { finding, report } from '../../report/test/helpers';
import { MAX_MASKED_BYTES } from '../src/commands/masked-file';
import { shareCopyOf, withShareCopies } from '../src/commands/share-copy';
import { writeReportFiles } from '../src/commands/shared';
import { DEFAULT_FOLDER } from './specs-folder-default';
import { tempProject } from './helpers';
import { heldFiles as holds } from './share-copy-helpers';

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PICTURE_BYTES = 30_000;
/** Bytes no compressor shortens, so that a picture and a log of this size cost about the same in a copy. */
const picture = (): Buffer => Buffer.concat([PNG_HEAD, randomBytes(PICTURE_BYTES)]);

const BOXED = 'screenshots/abc123def456-aaaaaaaa@375.png';
const PROBLEM_SHOT = 'screenshots/products@375.png';
const CLEAN_SHOT = 'screenshots/about@375.png';
const WHOLE = 'screenshots/products@375-full.png';
const PROBLEM_LOG = 'requests/products@375.json';
const CLEAN_LOG = 'requests/about@375.json';
const PAGE_TEXT = 'snapshots/about@375.yml';

/** A run with one page that has a problem and one that has none, and a file of every role. */
function sample(): Report {
  const pass = (route: string, slug: string) => ({
    route,
    url: `http://localhost:3100${route}`,
    viewport: 375,
    kind: 'page' as const,
    status: 200,
    durationMs: 900,
    metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 },
    screenshot: `screenshots/${slug}@375.png`,
    requestLog: `requests/${slug}@375.json`,
    ...(slug === 'products' ? { screenshotFull: WHOLE } : { snapshot: PAGE_TEXT }),
  });
  const problem = finding({ evidence: { screenshot: PROBLEM_SHOT, requestLog: PROBLEM_LOG, trace: 'traces/products@375.zip', pictures: [{ path: BOXED, viewport: 375, box: true }] } });
  return report([problem], { pages: [pass('/products', 'products'), pass('/about', 'about')] });
}

async function put(dir: string, rel: string, content: Buffer | string): Promise<void> {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), content);
}

/** A log as the run writes it (two spaces, a newline at the end): the mask prints JSON the same way, so a clean one comes out as it is. */
const logText = (entries: unknown): string => `${JSON.stringify(entries, null, 2)}\n`;

/** The run folder of `sample`, with its files. A log is one line of random text, so that it costs what a picture costs. */
async function runFolder(): Promise<string> {
  const dir = await tempProject();
  for (const rel of [BOXED, PROBLEM_SHOT, CLEAN_SHOT, WHOLE]) await put(dir, rel, picture());
  for (const rel of [PROBLEM_LOG, CLEAN_LOG]) await put(dir, rel, logText([{ url: randomBytes(PICTURE_BYTES).toString('base64') }]));
  await put(dir, PAGE_TEXT, '- heading "About us"\n');
  await put(dir, 'traces/products@375.zip', 'TRACE-SECRET-cookie=1');
  return dir;
}

async function copyOf(dir: string, run: Report = sample(), limit?: number, page = renderHtml(run)) {
  return shareCopyOf(dir, page, run, renderJson(run), limit);
}

describe('shareCopyOf', () => {
  it('holds each file the page links to, the page text and the whole result, byte for byte', async () => {
    const dir = await runFolder();
    const copy = await copyOf(dir);
    const held = holds(copy.html);
    expect([...held.keys()].sort()).toEqual([BOXED, PROBLEM_SHOT, CLEAN_SHOT, WHOLE, PROBLEM_LOG, CLEAN_LOG, PAGE_TEXT, 'report.json'].sort());
    for (const rel of [BOXED, WHOLE, PROBLEM_LOG, PAGE_TEXT]) expect(held.get(rel)?.equals(await readFile(join(dir, rel)))).toBe(true);
    expect(held.get('report.json')?.toString('utf8')).toBe(renderJson(sample()));
    expect(copy.warning).toBeUndefined();
  });

  it('never holds a trace, whose text is nowhere in the copy', async () => {
    const copy = await copyOf(await runFolder());
    expect(holds(copy.html).has('traces/products@375.zip')).toBe(false);
    expect(copy.html).not.toContain(Buffer.from('TRACE-SECRET').toString('base64').slice(0, 12));
    expect(copy.html).toContain('1 browser trace (a trace can hold a sign-in)');
  });

  it.each([
    ['a symbolic link to a file outside the run', async (dir: string, outside: string) => symlink(outside, join(dir, PROBLEM_SHOT))],
    ['a symbolic link to a file of the run', async (dir: string) => symlink(join(dir, BOXED), join(dir, PROBLEM_SHOT))],
    ['a folder', async (dir: string) => mkdir(join(dir, PROBLEM_SHOT)).then(() => undefined)],
    ['text under a picture name', async (dir: string) => writeFile(join(dir, PROBLEM_SHOT), '<svg onload="alert(1)">')],
  ])('leaves out %s', async (_what, plant) => {
    const dir = await runFolder();
    const outside = join(await tempProject(), 'outside.png');
    await writeFile(outside, picture());
    await rm(join(dir, PROBLEM_SHOT));
    await plant(dir, outside);
    const copy = await copyOf(dir);
    expect(holds(copy.html).has(PROBLEM_SHOT)).toBe(false);
    expect(holds(copy.html).has(BOXED)).toBe(true); // control: the rest is there
    expect(copy.html).not.toContain((await readFile(outside)).toString('base64').slice(20, 80));
  });

  it('leaves out a log that is reached through a linked folder', async () => {
    const dir = await runFolder();
    const elsewhere = await tempProject();
    await put(elsewhere, 'products@375.json', '["OUTSIDE"]');
    await rm(join(dir, 'requests'), { recursive: true });
    await symlink(elsewhere, join(dir, 'requests'));
    const copy = await copyOf(dir);
    expect(holds(copy.html).has(PROBLEM_LOG)).toBe(false);
    expect(holds(copy.html).has(BOXED)).toBe(true);
    // a file that is there and could not be read is not "not in the run folder" (U10)
    expect(copy.html).toMatch(/\d+ files? (?:was|were) left out because (?:it|they) could not be read\./);
    expect(copy.html).not.toMatch(/2 files? (?:was|were) not in the run folder/);
  });

  it('holds no file that a link names outside the allowed folders, a model log included', async () => {
    const dir = await runFolder();
    await put(dir, 'llm.jsonl', 'MODEL-PROMPT');
    const page = renderHtml(sample()).replace('</main>', '<a href="llm.jsonl">llm.jsonl</a><a href="../x.json">x</a></main>');
    const copy = await copyOf(dir, sample(), undefined, page);
    expect([...holds(copy.html).keys()]).not.toContain('llm.jsonl');
    expect(copy.html).not.toContain('href="llm.jsonl"');
    expect(copy.html).not.toContain('href="../x.json"');
  });

  it('masks a secret of a draft spec, which is not masked where it is written', async () => {
    const dir = await runFolder();
    await put(dir, 'drafts/new.md', 'purpose: the page at /cb?token=sk9x-planted\n');
    const run = { ...sample(), drafts: [{ route: '/new', file: 'drafts/new.md', drafted: 'model' as const }] };
    const copy = await copyOf(dir, run);
    expect(holds(copy.html).get('drafts/new.md')?.toString('utf8')).toBe('purpose: the page at /cb?token=REDACTED\n');
  });

  it('cannot be broken out of by the content of a file: the element holds base64 only', async () => {
    const dir = await runFolder();
    await put(dir, PROBLEM_LOG, logText(['</script><script>alert(1)</script>']));
    const copy = await copyOf(dir);
    expect(copy.html).not.toContain('alert(1)');
    expect(holds(copy.html).get(PROBLEM_LOG)?.toString('utf8')).toBe(logText(['</script><script>alert(1)</script>']));
  });

  it('masks a secret in a request log and in the text of a page, as it masks the report beside them', async () => {
    const dir = await runFolder();
    await put(dir, PROBLEM_LOG, logText([{ url: 'http://localhost:3100/api?access_token=PLANTEDSECRET1&page=2', note: 'Bearer abc.def.ghi' }]));
    await put(dir, PAGE_TEXT, '- link "Sign in" /url: /cb?access_token=PLANTEDSECRET2\n');
    const copy = await copyOf(dir);
    const log = holds(copy.html).get(PROBLEM_LOG)?.toString('utf8') ?? '';
    expect(log).toContain('access_token=REDACTED&page=2');
    expect(log).not.toContain('PLANTEDSECRET1');
    expect(holds(copy.html).get(PAGE_TEXT)?.toString('utf8')).toBe('- link "Sign in" /url: /cb?access_token=REDACTED\n');
    expect(holds(copy.html).has(BOXED)).toBe(true); // control: the rest is there
  });

  it('masks a log whose text is not JSON, as text', async () => {
    const dir = await runFolder();
    await put(dir, PROBLEM_LOG, 'GET /x?password=PLANTEDSECRET3 not json\n');
    const copy = await copyOf(dir);
    expect(holds(copy.html).get(PROBLEM_LOG)?.toString('utf8')).not.toContain('PLANTEDSECRET3');
  });

  it('leaves out, by name, a log too large to check for secrets, and says so in the copy', async () => {
    const dir = await runFolder();
    await put(dir, PROBLEM_LOG, logText([{ url: 'x'.repeat(MAX_MASKED_BYTES + 1) }]));
    const copy = await copyOf(dir);
    expect(holds(copy.html).has(PROBLEM_LOG)).toBe(false);
    expect(holds(copy.html).has(BOXED)).toBe(true); // control: the rest is there
    expect(copy.html).toContain('1 file was left out because it is too large to check for secrets.');
    expect(copy.html).not.toContain('not shown: too long to search');
  });

  it('says that the files were not in a run folder that was downloaded without them', async () => {
    const copy = await copyOf(await tempProject());
    expect([...holds(copy.html).keys()]).toEqual(['report.json']);
    expect(copy.html).toContain('7 files were not in the run folder.');
    expect(copy.warning).toBeUndefined();
  });

  it('gives a copy without pictures and a warning when the files cannot be added', async () => {
    const run = sample();
    const page = renderHtml(run);
    const copy = await shareCopyOf(await runFolder(), page, { ...run, pages: null } as unknown as Report, renderJson(run));
    expect(copy.warning).toMatch(/^the pictures and logs could not be added to the shareable copy: /);
    expect(holds(copy.html).size).toBe(0);
    expect(copy.html).toContain('The pictures and logs could not be added to this file.');
    expect(copy.html).not.toContain(`href="${PROBLEM_SHOT}"`);
  });

  it('keeps every file at a limit of exactly the size of the whole copy, and not one byte under', async () => {
    const dir = await runFolder();
    const whole = Buffer.byteLength((await copyOf(dir)).html);
    const at = await copyOf(dir, sample(), whole);
    expect(holds(at.html).size).toBe(8);
    expect(at.held, 'the 7 files of the run, not the result drawn from memory').toBe(7);
    expect(Buffer.byteLength(at.html)).toBe(whole);
    const under = await copyOf(dir, sample(), whole - 1);
    expect(holds(under.html).size).toBeLessThan(8);
    expect(Buffer.byteLength(under.html)).toBeLessThanOrEqual(whole - 1);
  });

  it('leaves out in order: whole pages, clean screens, other screens, clean logs, other logs, and boxed pictures last', async () => {
    const dir = await runFolder();
    const whole = Buffer.byteLength((await copyOf(dir)).html);
    // the files of each role in the order they are kept, with the result, which is small, among the logs of a problem
    const roles = [BOXED, PROBLEM_LOG, CLEAN_LOG, PROBLEM_SHOT, CLEAN_SHOT, WHOLE];
    const small = new Set([PAGE_TEXT, 'report.json']);
    const kept: string[] = [];
    // one file of each role is about 40 KB in the copy; each step takes away a little less than that
    for (let limit = whole; limit > 0; limit -= 10_000) {
      const copy = await copyOf(dir, sample(), limit);
      const held = [...holds(copy.html).keys()].filter((path) => !small.has(path));
      // whatever the limit, what is left out comes after everything that stays
      expect(held.sort(), `at ${limit} bytes`).toEqual(roles.slice(0, held.length).sort());
      kept.push(String(held.length));
    }
    expect([...new Set(kept)]).toEqual(['6', '5', '4', '3', '2', '1', '0']);
  });

  it('is within the limit at every limit, or says in a warning and in the copy how large it is when the page alone is over it', async () => {
    const dir = await runFolder();
    const whole = Buffer.byteLength((await copyOf(dir)).html);
    let over = 0;
    // the steps go on below the size of the page alone, where no file is left to leave out
    for (let limit = whole; limit > 0; limit -= 10_000) {
      const copy = await copyOf(dir, sample(), limit);
      const size = Buffer.byteLength(copy.html);
      if (size <= limit) {
        expect(copy.warning, `at ${limit} bytes`).toBeUndefined();
        continue;
      }
      over += 1;
      expect(holds(copy.html).size, `at ${limit} bytes`).toBe(0);
      expect(copy.warning, `at ${limit} bytes`).toContain(`the shareable copy is ${sizeText(size, 'up')}, over the limit of ${sizeText(limit, 'down')}`);
      expect(copy.html, `at ${limit} bytes`).toContain(`The file is ${sizeText(size, 'up')}, over the limit of ${sizeText(limit, 'down')}`);
    }
    expect(over, 'control: some limit is under the page alone').toBeGreaterThan(0);
  });

  it('says the true size of a copy whose page alone is far over the limit, as the size of the file', async () => {
    const run = sample();
    const long = { ...run, warnings: Array.from({ length: 400 }, (_, i) => `warning number ${i} ${'padding '.repeat(40)}`) };
    const copy = await copyOf(await runFolder(), long, 100_000);
    const size = Buffer.byteLength(copy.html);
    expect(size).toBeGreaterThan(100_000); // control: the page alone is over
    expect(copy.warning).toBe(
      `the shareable copy is ${sizeText(size, 'up')}, over the limit of 100 KB: the report page alone is that large, so it holds no pictures or logs`,
    );
    expect(copy.held, 'a copy over the limit holds no file').toBe(0);
    expect(copy.html).toContain('This one file holds no pictures or logs.');
    expect(copy.html).toContain(`The file is ${sizeText(size, 'up')}, over the limit of 100 KB: the page alone is that large, so no pictures or logs were added.`);
    expect(copy.html).not.toContain('to keep the file under');
  });

  it('never gives the room of a file that did not fit to a file that is left out before it', async () => {
    const dir = await runFolder();
    await put(dir, PROBLEM_LOG, JSON.stringify([{ url: randomBytes(3 * PICTURE_BYTES).toString('base64') }]));
    const whole = Buffer.byteLength((await copyOf(dir)).html);
    // room for all but most of the large log: the screens would fit in what it leaves free
    const copy = await copyOf(dir, sample(), whole - 6 * PICTURE_BYTES);
    const held = holds(copy.html);
    expect(held.has(PROBLEM_LOG)).toBe(false); // control: the large log did not fit
    expect(held.has(BOXED)).toBe(true);
    for (const later of [CLEAN_LOG, PROBLEM_SHOT, CLEAN_SHOT, WHOLE]) expect(held.has(later), later).toBe(false);
  });

  it('says in the copy how many files the limit left out', async () => {
    const dir = await runFolder();
    const whole = Buffer.byteLength((await copyOf(dir)).html);
    const limit = whole - 1000;
    const copy = await copyOf(dir, sample(), limit);
    expect(copy.html).toContain(`1 picture was left out to keep the file under ${sizeText(limit, 'down')}.`);
    expect(copy.html).not.toContain('under 25 MB');
  });

});

describe('shareCopyOf and the most it reads', () => {
  /** A run of `count` pages, each with a request log of `bytes` bytes of one valid JSON text. */
  async function manyLogs(count: number, bytes: number): Promise<{ dir: string; run: Report }> {
    const dir = await tempProject();
    const pages = Array.from({ length: count }, (_, i) => ({
      route: `/p${i}`,
      url: `http://localhost:3100/p${i}`,
      viewport: 375,
      kind: 'page' as const,
      status: 200,
      durationMs: 900,
      metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 },
      requestLog: `requests/p${i}@375.json`,
    }));
    for (const p of pages) await put(dir, p.requestLog, logText(['x'.repeat(bytes)]));
    return { dir, run: report([], { pages }) };
  }

  it('reads files until the total is at the limit and leaves the rest out by name, as logs the copy does not read', async () => {
    const { dir, run } = await manyLogs(8, 3_000_000);

    const copy = await shareCopyOf(dir, renderHtml(run), run, renderJson(run), SHARE_COPY_LIMIT_BYTES, 10_000_000);

    const held =[...holds(copy.html).keys()].filter((path) => path.startsWith('requests/'));
    expect(held).toHaveLength(3); // three of 3 MB are 9 MB; a fourth would pass 10 MB
    expect(copy.html).toContain('5 files were left out: the run holds more files than this copy reads.');
    expect(copy.html).not.toContain('to keep the file under');
  });

  it('reads everything while the total is under the limit', async () => {
    const { dir, run } = await manyLogs(4, 1_000_000);

    const copy = await shareCopyOf(dir, renderHtml(run), run, renderJson(run), SHARE_COPY_LIMIT_BYTES, 10_000_000);

    expect([...holds(copy.html).keys()].filter((path) => path.startsWith('requests/'))).toHaveLength(4);
    expect(copy.html).not.toContain('left out: the run holds more files');
  });
});

describe('writeReportFiles', () => {
  it('writes a copy that holds the files, and a page that says which file to send', async () => {
    const dir = await runFolder();
    await writeReportFiles(dir, sample(), {}, DEFAULT_FOLDER);
    const copy = await readFile(join(dir, 'smokejumper-20261203-120000-abcd.html'), 'utf8');
    expect(holds(copy).get(BOXED)?.equals(await readFile(join(dir, BOXED)))).toBe(true);
    const page = await readFile(join(dir, 'report.html'), 'utf8');
    expect(holds(page).size).toBe(0);
    expect(page).toContain('<a class="send-open" href="smokejumper-20261203-120000-abcd.html">');
    expect(page).toContain(`is one file of ${sizeText(Buffer.byteLength(copy), 'up')} with the pictures and logs inside. It shows the screens of your app`);
    expect(page).toContain(`href="${BOXED}"`); // the light page keeps its links
  });
});

describe('withShareCopies', () => {
  const NAME = 'smokejumper-20261203-120000-abcd.html';

  async function redraw(dir: string, run: Report): Promise<Map<string, string>> {
    const files = await withShareCopies(dir, run.run.id, [['report.html', renderHtml(run)], ['report.json', renderJson(run)]]);
    return new Map(files.map(([name, text]) => [name, text]));
  }

  it('draws each copy the folder holds again, with its files and the redacted report', async () => {
    const dir = await runFolder();
    await writeFile(join(dir, NAME), 'old');
    const run = sample();
    run.warnings = ['could not open http://user:hunter2pw@localhost:3100/'];
    const files = await redraw(dir, run);
    const copy = files.get(NAME) as string;
    expect(holds(copy).has(BOXED)).toBe(true);
    expect(holds(copy).get('report.json')?.toString('utf8')).not.toContain('hunter2pw');
    expect(holds(copy).get('report.json')?.toString('utf8')).toContain('could not open http://REDACTED@localhost:3100/');
    expect(files.get('report.html')).toContain(`<a class="send-open" href="${NAME}">`);
    expect(files.get('report.html')).toContain(`is one file of ${sizeText(Buffer.byteLength(copy), 'up')} with the pictures`);
  });

  it('reads report.json from the folder when the redraw writes none', async () => {
    const dir = await runFolder();
    await writeFile(join(dir, NAME), 'old');
    await writeFile(join(dir, 'report.json'), renderJson(sample()));
    const files = await withShareCopies(dir, sample().run.id, [['report.html', renderHtml(sample())]]);
    expect(holds(new Map(files).get(NAME) as string).has('report.json')).toBe(true);
  });

  it('does not say the copy holds the pictures and logs when the redraw of the copy failed (U4)', async () => {
    const dir = await runFolder();
    await writeFile(join(dir, NAME), 'old');
    const warnings: string[] = [];
    const files = await withShareCopies(dir, sample().run.id, [['report.html', renderHtml(sample())], ['report.json', 'not json']], (text) => warnings.push(text));
    const page = new Map(files).get('report.html') as string;
    expect(warnings.join(' '), 'control: the copy failed').toContain('could not be added');
    expect(holds(new Map(files).get(NAME) as string).size, 'control: it holds none').toBe(0);
    expect(page).toContain('without pictures or logs: the note at its top says why');
    expect(page).not.toContain('that holds the pictures and logs');
  });

  it('makes no copy where there is none, and then the page names none', async () => {
    const dir = await runFolder();
    const files = await redraw(dir, sample());
    expect([...files.keys()]).toEqual(['report.html', 'report.json']);
    expect(files.get('report.html')).not.toContain('data-part="send"');
  });
});
