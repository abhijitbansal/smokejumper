import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import { EXTRA_MEMBERS_PAGE, MEMBERS_PER_CARD } from '../src/html/finding-members';
import { findingItem, findingRows } from '../src/html/tab-findings';
import { dataValues, finding, report, tab, textOf } from './helpers';
import { blocksOf, blockTags, divFrom, ID_A, ID_B, manyMembers, memberOn, membersReport, shownMarkup } from './members-shared';

const cardOf = (r = membersReport()): string => {
  const ctx = buildCtx(r, {});
  return findingItem(ctx, ctx.groups[0]!);
};

describe('a card of one problem on several pages (D414)', () => {
  it.each([
    ['its message', 'Request failed on page B'],
    ['its element', '.card-b'],
    ['its request', 'GET http://localhost:3100/api/b'],
    ['its screen size', 'at 1440 px'],
    ['its picture', 'screenshots/own-b@1440.png'],
    ['its trace', 'traces/b.zip'],
    ['its request log', 'requests/b.json'],
    ['its spec line', 'smokejumper/specs/b.md:3'],
  ])('holds for the second page %s, hidden until a filter picks it', (_what, text) => {
    expect(blocksOf(cardOf(), ID_B)).toContain(text);
    expect(shownMarkup(cardOf())).not.toContain(text);
  });

  it('hides every block of the other pages and none of the first', () => {
    const card = cardOf();
    expect(blockTags(card, ID_B).length).toBeGreaterThan(0);
    for (const tag of blockTags(card, ID_B)) expect(tag).toMatch(/ hidden>$/);
    for (const tag of blockTags(card, ID_A)) expect(tag).not.toContain('hidden');
  });

  it('writes what every page shares once, outside the blocks', () => {
    const card = cardOf(membersReport([memberOn('a', { message: 'Same words' }), memberOn('b', { message: 'Same words' })]));
    expect(card.match(/Same words/g)).toHaveLength(1);
    expect(blocksOf(card, ID_A)).not.toContain('Same words');
  });

  it('shows the pictures of each page under that page only, not the first page’s for all of them', () => {
    const card = cardOf();
    expect(blocksOf(card, ID_A)).toContain('screenshots/own-a@375.png');
    expect(blocksOf(card, ID_A)).not.toContain('own-b');
    expect(blocksOf(card, ID_B)).not.toContain('own-a');
  });

  it('with no script shows the first page, then the list of the others and no duplicate of it', () => {
    const shown = shownMarkup(cardOf());
    expect(shown).toContain('Request failed on page A');
    expect(shown).not.toContain('Request failed on page B');
    expect(shown).toContain('<summary>Also on 1 other page</summary>');
    expect(shown).toContain(`<li data-other="${ID_B}"><a href="#findings?route=%2Fb" data-also="${ID_B}"><code>/b</code></a>`);
    expect(shown).not.toContain(`data-other="${ID_A}"`);
    expect(cardOf()).toContain(`<li data-other="${ID_A}" hidden>`);
  });

  it('a finding on one page has no list of others and no hidden block', () => {
    const card = cardOf(report([finding()]));
    expect(card).not.toContain('class="also"');
    expect(card).not.toContain('data-of=');
    expect(card).not.toContain('data-anchor');
  });

  it('gives every other member an anchor of its own id on the card, outside the hidden blocks', () => {
    const card = cardOf();
    expect(card).toContain(`<article id="finding-${ID_A}" data-finding="${ID_A}"`);
    expect(shownMarkup(card)).toContain(`<span id="finding-${ID_B}" data-anchor="${ID_B}"></span>`);
    const html = renderHtml(membersReport());
    expect(html.match(new RegExp(`id="finding-${ID_A}"`, 'g'))).toHaveLength(1);
    expect(html.match(new RegExp(`id="finding-${ID_B}"`, 'g'))).toHaveLength(1);
  });

  it('keeps one data-finding for the whole card', () => {
    expect(dataValues(cardOf(), 'finding')).toEqual([ID_A]);
  });

  it('says for each page why it is ignored, when all of them are', () => {
    const ignored = (route: 'a' | 'b') => memberOn(route, { status: 'suppressed', gating: false, suppression: { pattern: route, reason: `known on ${route}` } });
    const card = cardOf(membersReport([ignored('a'), ignored('b')]));
    expect(textOf(shownMarkup(card))).toContain('suppressed: known on a');
    expect(textOf(shownMarkup(card))).not.toContain('known on b');
  });

  it('gives the script every member with its route, widths and searchable text', () => {
    const [row] = findingRows(buildCtx(membersReport(), {}));
    expect(row!.members).toEqual([
      { id: ID_A, route: '/a', widths: [375], text: '/a failed-requests request failed on page a http://localhost:3100/a http://localhost:3100/api/a' },
      { id: ID_B, route: '/b', widths: [1440], text: '/b failed-requests request failed on page b http://localhost:3100/b http://localhost:3100/api/b' },
    ]);
  });

  it('adds no members to the row of a finding on one page', () => {
    expect(findingRows(buildCtx(report([finding()]), {}))[0]).not.toHaveProperty('members');
  });
});

describe('a group larger than a card renders', () => {
  const big = membersReport(manyMembers(MEMBERS_PER_CARD + 5));
  const card = cardOf(big);
  const idOf = (n: number): string => `c${String(n).padStart(11, '0')}`;

  it('renders the blocks of the first members up to the cap and none past it', () => {
    expect(MEMBERS_PER_CARD).toBe(20);
    expect(card).toContain(`data-of="${idOf(20)}"`);
    expect(card).not.toContain(`data-of="${idOf(21)}"`);
    expect(card).not.toContain(`own-${idOf(21)}`);
  });

  it('still lists and anchors the members past the cap', () => {
    expect(card).toContain(`data-other="${idOf(25)}"`);
    expect(card).toContain(`id="finding-${idOf(25)}"`);
  });

  it('gives the script what to write for a member past the cap, and nothing extra for a rendered one', () => {
    const members = findingRows(buildCtx(big, {}))[0]!.members!;
    expect(members[20]).toEqual({
      id: idOf(21), route: '/p021', widths: [375], text: '/p021 overflow text is clipped on /p021 http://localhost:3100/p021',
      far: { sizes: 'at 375 px', message: 'Text is clipped on /p021', url: 'http://localhost:3100/p021', selector: '.row-21' },
    });
    expect(members[19]).not.toHaveProperty('far');
  });

  it('holds one empty block for those, which says that their files are not on the page and links none', () => {
    const beyond = divFrom(card, '<div data-beyond');
    expect(beyond).toContain('hidden');
    expect(textOf(beyond)).toContain('The pictures and files of this page are not on this report page.');
    expect(beyond).not.toMatch(/<(a|img)\b/);
    expect(cardOf(membersReport(manyMembers(MEMBERS_PER_CARD)))).not.toContain('data-beyond');
  });

  it('caps the extra blocks of the whole page, later cards getting none but the first', () => {
    const groups = Math.ceil(EXTRA_MEMBERS_PAGE / (MEMBERS_PER_CARD - 1)) + 2;
    const findings = Array.from({ length: groups }, (_, g) => manyMembers(MEMBERS_PER_CARD, () => ({}), `${g}`.padEnd(64, 'f'), `${(g % 16).toString(16)}${(g >> 4).toString(16)}`)).flat();
    const html = tab(renderHtml(membersReport(findings)), 'findings');
    const extra = (html.match(/data-slot="where" hidden/g) ?? []).length;
    expect(extra).toBe(EXTRA_MEMBERS_PAGE);
    expect((html.match(/ data-finding="/g) ?? []).length).toBe(groups);
  });

  it('keeps one defect on 300 routes, ten times over, under 4 MiB of Findings tab', () => {
    const findings = Array.from({ length: 10 }, (_, g) => manyMembers(300, () => ({}), `${g}`.padEnd(64, 'f'), `${g}`)).flat();
    const html = tab(renderHtml(membersReport(findings)), 'findings');
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(4 * 1024 * 1024);
  });
});

describe('text of the report on a member block', () => {
  it('is only text', () => {
    const hostile = '"><img src=x onerror=alert(1)>';
    const card = cardOf(membersReport([memberOn('a'), memberOn('b', { route: `/${hostile}`, message: hostile, selector: hostile, id: hostile })]));
    expect(card).not.toContain('<img src=x');
  });
});
