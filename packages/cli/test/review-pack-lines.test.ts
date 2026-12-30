import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { gatingFinding, pg, project, report, review, TINY_PNG } from './review-shared';
import { packFiles } from './pack-files';

// What `pack.md` says: each line once, short selectors, the start page, the slices, and a last step of sorting.

const finding = (route: string, message: string, over: Partial<Finding> = {}): Finding => ({
  ...gatingFinding(),
  id: `${route}-${message}`,
  fingerprint: `${route}-${message}`,
  route,
  url: `http://localhost:3100${route}`,
  message,
  ...over,
});

const routes = (names: string[], findings: Finding[] = [], extra: Partial<Report> = {}): Report => ({
  ...report(names.flatMap((route) => [pg(route, 375), pg(route, 1440)]), findings),
  judgments: [],
  warnings: [],
  ...extra,
});

async function packed(rep: Report, args: string[] = [], files: Record<string, Buffer> = {}) {
  const p = await project(rep);
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(p.dir, name), bytes);
  const r = await review(p.cwd, [p.dir, ...args]);
  expect(r).toMatchObject({ code: 0 });
  const md = await packFiles(p.dir);
  const json = JSON.parse(await readFile(join(p.dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ route: string }>; leftOutRoutes: string[] };
  return { ...p, md, json };
}

/** What `pack.md` says of one route: from its heading to the next one. */
const section = (md: string, route: string): string => (md.split(`## \`${route}\`\n`)[1] ?? '').split('\n## ')[0] as string;

describe('pack.md writes a line that every route has once', () => {
  const headers = ['/a', '/b', '/c'].map((route) => finding(route, 'The header has low contrast', { source: 'a11y' }));

  it('above the routes, and each route keeps its own', async () => {
    const { md } = await packed(routes(['/a', '/b', '/c'], [...headers, finding('/b', 'Logo is clipped')]));
    // once in each of the two page jobs
    expect(md.split('The header has low contrast')).toHaveLength(3);
    expect(md).toContain('Reported by the code checks on every route (do not repeat):\n\n- [high] a11y: `The header has low contrast`\n');
    expect(section(md, '/b')).toContain('- Already reported by the code checks (do not repeat):\n  - [high] overflow: `Logo is clipped`');
    expect(section(md, '/a')).toContain('- Already reported by the code checks: only the lines above.');
  });

  it('with one route, on the route as before', async () => {
    const { md } = await packed(routes(['/a'], [headers[0] as Finding]));
    expect(md).not.toContain('on every route');
    expect(section(md, '/a')).toContain('  - [high] a11y: `The header has low contrast`');
  });
});

describe('long selectors are shortened in the code-check lines', () => {
  const said = async (message: string): Promise<string> => section((await packed(routes(['/a'], [finding('/a', message)]))).md, '/a');

  it('keeps the last two parts of a long chain', async () => {
    const message = 'Low contrast (color-contrast) at body > div.layout.flex.min-h-screen.flex-col > main.container.mx-auto > section.grid.gap-6 > div.card:nth-of-type(2) > p';
    expect(await said(message)).toContain('`Low contrast (color-contrast) at … > div.card:nth-of-type(2) > p`');
  });

  it('cuts one long selector in the middle', async () => {
    const selector = `span.${Array.from({ length: 12 }, (_, i) => `class-number-${i}`).join('.')}`;
    const line = await said(`Text is clipped horizontally by ${selector} (content is 410px wide)`);
    expect(line).toContain(`${selector.slice(0, 40)}…${selector.slice(-20)} (content is 410px wide)`);
    expect(line).not.toContain('class-number-6');
  });

  it.each([
    ['a short chain', 'Low contrast at main > p.lead'],
    ['a long address', `GET /assets/${'very-long-name.'.repeat(8)}js returned 404 (script)`],
    ['text in quotes that reads like a chain', 'div.crumbs covers "Home > Shop > Kitchen > Cookware > Pans > Frying pans > Non-stick frying pans and lids > 28 cm" at 375px'],
  ])('leaves %s as it is', async (_what, message) => {
    expect(await said(message)).toContain(`\`${message}\``);
  });
});

describe('the start page is always among the reviewed pages', () => {
  // the routes with findings come first, so without the rule the home page is the first one cut
  const names = ['/', '/a', '/b', '/c'];
  const findings = ['/a', '/b', '/c'].map((route) => finding(route, `broken ${route}`));

  it('takes the last place of --max-pages, so that the pack holds no more routes than asked for', async () => {
    const { json, md } = await packed(routes(names, findings), ['--max-pages', '2']);
    expect(json.routes.map((r) => r.route)).toEqual(['/a', '/']);
    expect(json.leftOutRoutes).toEqual(['/b', '/c']);
    expect(md).toContain('2 routes were left out to keep the review small: `/b, /c`.');
  });

  it('leaves the route with the finding in a pack of one', async () => {
    const { json } = await packed(routes(names, findings), ['--max-pages', '1']);
    expect(json.routes.map((r) => r.route)).toEqual(['/a']);
  });

  it('is the page the crawl started on, when the run says which', async () => {
    const rep = routes(['/', '/a', '/b', '/docs'], findings.slice(0, 2));
    const { json } = await packed({ ...rep, run: { ...rep.run, mode: 'crawl', startRoute: '/docs' } }, ['--max-pages', '2']);
    expect(json.routes.map((r) => r.route)).toEqual(['/a', '/docs']);
  });

  it('changes nothing when the start page is kept anyway', async () => {
    const { json, md } = await packed(routes(names, findings), ['--max-pages', '4']);
    expect(md).not.toContain('left out to keep the review small');
    expect(json.routes.map((r) => r.route)).toEqual(['/a', '/b', '/c', '/']);
  });
});

/** A PNG with the given height in its header. */
const png = (height: number): Buffer => {
  const out = Buffer.from(TINY_PNG);
  out.writeUInt32BE(height, 20);
  return out;
};

describe('pack.md names the slices of a page', () => {
  const stem = 'screenshots/long@375';
  const long = (): Report => {
    const over: Partial<PageResult> = { screenshotFull: `${stem}-full.png`, screenshotParts: [`${stem}-part1.png`, `${stem}-part2.png`] };
    return report([pg('/long', 375, over)]);
  };
  const files = { [`${stem}-part1.png`]: png(1200), [`${stem}-part2.png`]: png(1200), [`${stem}-full.png`]: png(5000) };

  it('under the screen of their width, with what they do not show', async () => {
    const { md, dir } = await packed(long(), [], files);
    expect(section(md, '/long')).toContain(
      [`  - 375 px: ${join(dir, stem)}.png`, '    - further down, from the top, in the same folder: long@375-part1.png, long@375-part2.png', '    - whole page, in the same folder: long@375-full.png', '    - The slices show the top 2400 px of a page 5000 px high: the last 2600 px are not shown.'].join('\n'),
    );
    expect(md).toContain('Where a route lists slices, they show the page further down.');
  });

  it('but not a slice that is a link out of the run', async () => {
    const p = await project(long());
    await writeFile(join(p.dir, `${stem}-part1.png`), png(1200));
    await writeFile(join(p.cwd, 'outside.png'), png(1200));
    await symlink(join(p.cwd, 'outside.png'), join(p.dir, `${stem}-part2.png`));
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    expect(await readFile(join(p.dir, 'review', 'read-1.md'), 'utf8')).not.toContain('long@375-part2.png');
    for (const name of ['pages-1.md', 'visual-1.md']) {
      const text = await readFile(join(p.dir, 'review', name), 'utf8');
      expect(text, name).toContain('long@375-part1.png');
      expect(text, name).not.toContain('long@375-part2.png');
    }
  });

  it('also with --no-visual', async () => {
    const { md } = await packed(long(), ['--no-visual'], files);
    expect(section(md, '/long')).toContain('- further down, from the top, in the same folder: long@375-part1.png, long@375-part2.png');
  });

  it('says nothing of slices for a run without them', async () => {
    const { md } = await packed(routes(['/a']));
    expect(md).not.toMatch(/further down|slices|not shown/);
    expect(md).toContain('Screenshots show the first viewport only (the top of the page, not the whole of it).');
  });
});

describe('pack.md ends the job with a last step of sorting', () => {
  it.each([
    'Join small faults of one kind into one finding that lists every place: join them, do not leave one out.',
    'A small fault with evidence stays, as `low`: only an opinion with nothing to show is no finding.',
    'What is inside a third party\'s content, such as an advert or an embedded player, is not the site\'s fault.',
    'A claim that a link leads wrong or that something is missing names its evidence: the address in the page text, or the screenshot where the thing should be.',
  ])('%s', async (line) => {
    expect((await packed(routes(['/a']))).md).toContain(line);
  });

  // D654: a stray comma is no wrong word, and the owner fixes such slips in one go
  it('sorts a slip in punctuation as small, and a wrong word not', async () => {
    const { md } = await packed(routes(['/a']));
    const [not, small] = ['   - Not small,', '   - Small,'].map((start) => md.split('\n').find((line) => line.startsWith(start))!);
    expect(small).toContain('a comma, full stop, hyphen or space too many or too few');
    expect(not).toContain('a word is wrong (a typing slip, grammar, a missing word, a wrong term or name)');
    expect(not).not.toContain('comma');
  });

  // D555: no wording invites a reader to drop what is small
  it('invites no one to drop a small finding', async () => {
    const { md } = await packed(routes(['/a']));
    // the step that sorts the small ones names matters of taste, to put them into one line: it drops none (D650)
    const sort = /^\d+\. Sort the findings[^]*?(?=^\d+\. )/m.exec(md)![0];
    expect(sort).toContain('with every place kept');
    expect(md.replace(sort, '')).not.toMatch(/taste|drop what|is not empty/i);
    // the control: the rules are there to be read
    expect(md).toContain('## Before you write the answer');
  });
});

describe('the line about judge inputs says the one cause that applies', () => {
  const note = async (rep: Report): Promise<string> => (/^no invariants to judge: .*$/m.exec((await packed(rep)).md)?.[0] ?? '');

  it('a crawl', async () => {
    const rep = routes(['/a']);
    expect(await note({ ...rep, run: { ...rep.run, mode: 'crawl' } })).toBe('no invariants to judge: report.json lists no judgeInputs, because the run was a crawl');
  });

  it('a model judged them', async () => {
    expect(await note(routes(['/a'], [], { judgments: report([]).judgments }))).toBe('no invariants to judge: report.json lists no judgeInputs, because a model judged them in the run');
  });

  it('a page was not captured', async () => {
    const rep = routes(['/a'], [], { warnings: ['judge input not saved for cart: the page pass at 1440 px saved no picture or no text of its page'] });
    expect(await note(rep)).toBe('no invariants to judge: report.json lists no judgeInputs, because a page with invariants was not captured (see the warnings of the run)');
  });
});
