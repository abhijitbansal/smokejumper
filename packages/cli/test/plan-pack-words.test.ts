import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { PlanPack } from '../src/commands/plan-answer';
import { renderPlanPackMarkdown, writePackRoutes } from '../src/commands/plan-pack';
import type { PlannedPage } from '../src/commands/plan-pages';

// What pack.md tells the agent about how a run will read its answer, and about what it cannot see in the page text.

const HOST = 'http://shop.test';
const at = (path: string): string => `${HOST}${path}`;
type Extra = Partial<PlannedPage['page']>;
const planned = (route: string, extra: Extra = {}): PlannedPage => ({ route, page: { url: at(route), pathname: route, title: 'Page', ariaSnapshot: '- main', links: [], ...extra } });

async function packOf(pages: PlannedPage[], over: Partial<PlanPack> = {}): Promise<{ lines: string[]; md: string; runDir: string; routes: PlanPack['routes'] }> {
  const runDir = await makeTempDir('sj-plan-words-');
  await mkdir(join(runDir, 'plan'), { recursive: true });
  const routes = await writePackRoutes(runDir, pages, HOST);
  const pack: PlanPack = { schemaVersion: 1, runDir, configPath: '', specsDir: '', baseURL: HOST, routes, answerPath: join(runDir, 'plan', 'answer.json'), ingestCommand: 'x', widths: [1440, 375], ...over };
  const md = renderPlanPackMarkdown(pack);
  return { md, lines: md.split('\n'), runDir, routes };
}

describe('the rules of a plan pack', () => {
  it('say how a Click name is matched, with the controls in the order a run asks them', async () => {
    const { lines } = await packOf([planned('/a')]);
    expect(lines).toContain(
      '- How a run finds the name of a `Click`: one visible control of that accessible name, asked as button, link, menu item, tab, switch, checkbox and radio; a name that is exactly yours first, then a name that holds it, in any case. Only when no control has it, the text of the page. When two or more controls answer, the step is not taken, except that several plain links (a real address that is not the page itself, no script handler) to one and the same address count as one, unless the name deletes or signs out: write a name that only one has, or say which is meant by ending the step with `(nth 2)` (the second in page order, 1 is the first; a `Fill`, `Select`, `Check` or `Uncheck` takes it too). The page text cannot show a script handler: when it holds two or more links of the name, end the step with `(nth 1)`. A switch, checkbox or radio button is not asked by a part of its name when a text of the page says the name exactly: the text is clicked.',
    );
    expect(lines).toContain('- How a run checks `shows "<text>"`: any visible text of the page that holds it, in any case, one or many.');
  });

  it('say that the page text is one state of the page, and what a flow may expect of another (D592)', async () => {
    const { lines } = await packOf([planned('/a')]);
    expect(lines).toContain('- A page text file is its page as it first loaded: what a step opens or changes is not in it. Do not guess such a text: let `expect` say what the step is sure to bring about, such as `URL contains /<path>`, or leave `expect` out.');
  });

  it('say what a second ingest does to a draft of this run (D592)', async () => {
    const { md } = await packOf([planned('/a')]);
    expect(md).toContain('it writes each draft as a spec with `status: draft` and prints one line per route. A spec of yours is never written over. Run again after you changed the answer, it rewrites the drafts that it wrote itself and that are as it left them.');
    expect(md).not.toContain('never over a file that exists');
  });

  it('say what a weak flow and a rule that cannot be judged are (D592)', async () => {
    const { lines } = await packOf([planned('/a')]);
    expect(lines).toContain('- A flow of one step with no `expect` shows only that the step can be taken: go on to the step that shows the result, or say the result in `expect`.');
    expect(lines).toContain('- An invariant is judged on pictures that end 12,000 px down a page, sooner on a page that scrolls inside a box: on a long page, do not write one about what is further down, or about every item. Nor one about what only a click shows: the other slides of a carousel, a closed menu or panel.');
  });

  it('say when a Select must name its list', async () => {
    const { md } = await packOf([planned('/a')]);
    expect(md).toContain('`Select <option>` takes a radio button, an option that is on screen, or else the one list on screen that has an option of exactly that text: when two lists have it, name the list with `from`.');
  });

  it('say at which width flows run', async () => {
    const { lines } = await packOf([planned('/a')]);
    expect(lines).toContain('- A run plays each flow once, at the widest width of the config (1440 px). The page checks run at 375 and 1440 px.');
  });

  it.each([
    ['two widths', [1440, 375], '- An invariant is judged at 1440 px and at 375 px too: write only what holds at both.'],
    ['three widths, the widest and the narrowest of them', [768, 1440, 390], '- An invariant is judged at 1440 px and at 390 px too: write only what holds at both.'],
  ])('say that a rule must hold on the phone picture too, with %s', async (_what, widths, line) => {
    const { lines } = await packOf([planned('/a')], { widths });
    expect(lines).toContain(line);
  });

  it('say nothing of a second width for a config with one', async () => {
    const { md } = await packOf([planned('/a')], { widths: [1440] });
    expect(md).not.toContain('An invariant is judged at');
  });

  it('say nothing of widths when the pack has none', async () => {
    const { md } = await packOf([planned('/a')], { widths: undefined });
    expect(md).not.toContain('widest width');
  });
});

describe('the pictures of a plan pack', () => {
  const png = (text: string): Buffer => Buffer.from(text);
  const both = { screenshot: png('wide'), narrowScreenshot: png('narrow') };

  it('are the ones a flow is played at and an invariant is judged at: the widest and the narrowest width, each named', async () => {
    const { runDir, routes, lines } = await packOf([planned('/a', both)], { widths: [768, 1920, 390] });

    expect(routes[0]).toMatchObject({ screenshot: join('plan', '1.png'), narrowScreenshot: join('plan', '1-narrow.png') });
    expect(await readFile(join(runDir, 'plan', '1.png'), 'utf8')).toBe('wide');
    expect(await readFile(join(runDir, 'plan', '1-narrow.png'), 'utf8')).toBe('narrow');
    expect(lines).toContain(`- Screenshot at 1920 px (first viewport only): ${join(runDir, 'plan', '1.png')}`);
    expect(lines).toContain(`- Screenshot at 390 px (first viewport only): ${join(runDir, 'plan', '1-narrow.png')}`);
  });

  it('are one when the config has one width', async () => {
    const { md, routes, lines, runDir } = await packOf([planned('/a', { screenshot: png('wide') })], { widths: [1280] });

    expect(routes[0]).not.toHaveProperty('narrowScreenshot');
    expect(lines).toContain(`- Screenshot at 1280 px (first viewport only): ${join(runDir, 'plan', '1.png')}`);
    expect(md.match(/^- Screenshot/gm)).toHaveLength(1);
  });

  it('are none when the page gave none', async () => {
    const { lines } = await packOf([planned('/a')]);

    expect(lines).toContain('- Screenshot: none was saved for this route; draft from the page text only.');
  });
});

describe('the links of a plan pack', () => {
  const nav = [at('/home'), at('/pricing'), at('/docs')];

  it('lists the links that every route has once', async () => {
    const { lines, md } = await packOf([planned('/a', { links: [...nav, at('/only-a')] }), planned('/b', { links: nav })]);
    const start = lines.indexOf('# Links on every route (3, same-origin only)');
    expect(lines.slice(start + 1, start + 6)).toEqual(['', `- \`${at('/home')}\``, `- \`${at('/pricing')}\``, `- \`${at('/docs')}\``, '']);
    expect(md.split(`\`${at('/docs')}\``).length - 1).toBe(1);
    expect(lines).toContain('- Links (1 of its own, same-origin only, beside the 3 on every route):');
    expect(lines).toContain('- Links: the 3 on every route, and none of its own.');
  });

  it('lists the links of a single route with it', async () => {
    const { md, lines } = await packOf([planned('/a', { links: nav })]);
    expect(md).not.toContain('on every route');
    expect(lines).toContain('- Links (3, same-origin only):');
  });

  it('marks a link that opens a new tab and one that a narrow screen hides', async () => {
    const { lines } = await packOf([planned('/a', { links: nav, newTabLinks: [at('/docs')], narrowHiddenLinks: [at('/pricing'), at('/docs')] })]);
    expect(lines).toContain(`  - \`${at('/home')}\``);
    expect(lines).toContain(`  - \`${at('/pricing')}\` (hidden at 375 px)`);
    expect(lines).toContain(`  - \`${at('/docs')}\` (opens a new tab; hidden at 375 px)`);
  });
});

describe('the page text of a plan pack', () => {
  const long = Array.from({ length: 700 }, (_, i) => `- paragraph: line number ${i} of the page`).join('\n');

  it('is cut at the end of a line, and pack.md says so', async () => {
    const { runDir, routes, lines } = await packOf([planned('/a', { ariaSnapshot: long })]);
    const text = await readFile(join(runDir, 'plan', '1.yml'), 'utf8');
    const kept = text.trimEnd().split('\n');

    expect(routes[0]?.textCut).toBe(true);
    expect(kept.at(-1)).toBe('[truncated]');
    expect(kept.at(-2)).toMatch(/^- paragraph: line number \d+ of the page$/);
    expect(text.length).toBeLessThanOrEqual(12_000 + '\n[truncated]\n'.length);
    expect(lines).toContain(`- Page text: ${join(runDir, 'plan', '1.yml')} (cut: the page holds more than this file, so a name that is not in it may still be on the page)`);
  });

  it('cuts one very long line after a whole word, and keeps the rest of it', async () => {
    const { runDir } = await packOf([planned('/a', { ariaSnapshot: `- paragraph: ${'words '.repeat(3000)}` })]);
    const text = await readFile(join(runDir, 'plan', '1.yml'), 'utf8');

    expect(text.endsWith(' words\n[truncated]\n')).toBe(true);
    expect(text.length).toBeGreaterThan(11_900);
  });

  it('says nothing of a cut when the whole text is there', async () => {
    const { runDir, routes, lines } = await packOf([planned('/a')]);
    expect(routes[0]?.textCut).toBeUndefined();
    expect(lines).toContain(`- Page text: ${join(runDir, 'plan', '1.yml')}`);
  });
});
