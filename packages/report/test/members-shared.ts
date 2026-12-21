import type { Finding, PageResult, Report } from '@smokejumper/core';
import { finding, report } from './helpers';

export const ID_A = 'aaaaaaaaaaa1';
export const ID_B = 'bbbbbbbbbbb2';
export const GROUP_KEY = 'e'.repeat(64);

/** One defect on two routes, each with its own message, element, request, pictures and files. */
export function memberOn(route: 'a' | 'b', over: Partial<Finding> = {}): Finding {
  const id = route === 'a' ? ID_A : ID_B;
  const width = route === 'a' ? 375 : 1440;
  return finding({
    id, fingerprint: id.padEnd(64, '0'), groupKey: GROUP_KEY, source: 'failed-requests', route: `/${route}`, url: `http://localhost:3100/${route}`,
    viewports: [width], message: `Request failed on page ${route.toUpperCase()}`, selector: `.card-${route}`,
    request: { method: 'GET', url: `http://localhost:3100/api/${route}`, status: 500 },
    evidence: {
      screenshot: `screenshots/${route}@${width}.png`, trace: `traces/${route}.zip`, requestLog: `requests/${route}.json`,
      specFile: `smokejumper/specs/${route}.md`, specLine: 3,
      pictures: [{ path: `screenshots/own-${route}@${width}.png`, viewport: width, box: true }],
    },
    ...over,
  });
}

/** A report that holds `findings`, with the page pass of each. */
export function membersReport(findings: Finding[] = [memberOn('a'), memberOn('b')]): Report {
  const pages = findings.flatMap((f): PageResult[] =>
    f.viewports.map((viewport) => ({ route: f.route, url: f.url, viewport, kind: 'page', status: 200, durationMs: 900, metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 } })),
  );
  return report(findings, { pages });
}

/** `n` members of one group, on routes `/p001`, `/p002`, ..., with 12-hex ids. */
export function manyMembers(n: number, over: (i: number) => Partial<Finding> = () => ({}), group = GROUP_KEY, prefix = 'c'): Finding[] {
  return Array.from({ length: n }, (_, i) => {
    const route = `/p${String(i + 1).padStart(3, '0')}`;
    const id = `${prefix}${String(i + 1).padStart(11, '0')}`;
    return finding({
      id, fingerprint: id.padEnd(64, '0'), groupKey: group, route, url: `http://localhost:3100${route}`, viewports: [375],
      message: `Text is clipped on ${route}`, selector: `.row-${i + 1}`,
      evidence: { screenshot: `screenshots/${id}.png`, trace: `traces/${id}.zip`, requestLog: `requests/${id}.json`, pictures: [{ path: `screenshots/own-${id}.png`, viewport: 375, box: true }] },
      ...over(i),
    });
  });
}

/** The element that starts at the first match of `opening` (a `<div` start tag), with every div inside it. */
export function divFrom(html: string, opening: string): string {
  const start = html.indexOf(opening);
  if (start === -1) throw new Error(`no element "${opening}"`);
  const tags = /<div\b|<\/div>/g;
  tags.lastIndex = start;
  let depth = 0;
  for (let hit = tags.exec(html); hit !== null; hit = tags.exec(html)) {
    depth += hit[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(start, hit.index + hit[0].length);
  }
  throw new Error(`"${opening}" is not closed`);
}

/** Every block of one member on a card, in page order. */
export function blocksOf(card: string, id: string): string {
  const starts = [...card.matchAll(new RegExp(`<div data-of="${id}"`, 'g'))].map((hit) => hit.index);
  if (starts.length === 0) throw new Error(`no block of ${id} on the card`);
  return starts.map((at) => divFrom(card.slice(at), '<div data-of=')).join('');
}

/** The start tags of the blocks of one member. */
export const blockTags = (card: string, id: string): string[] => card.match(new RegExp(`<div data-of="${id}"[^>]*>`, 'g')) ?? [];

/** A card as it is in the markup, with no script run: every element that carries `hidden` is left out. */
export function shownMarkup(html: string): string {
  let out = html;
  const hidden = /<(div|li|details)\b[^>]*\shidden(?=[\s>])[^>]*>/;
  for (let hit = hidden.exec(out); hit !== null; hit = hidden.exec(out)) {
    const tags = new RegExp(`<${hit[1]}\\b|</${hit[1]}>`, 'g');
    tags.lastIndex = hit.index;
    let depth = 0;
    let end = out.length;
    for (let tag = tags.exec(out); tag !== null; tag = tags.exec(out)) {
      depth += tag[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        end = tag.index + tag[0].length;
        break;
      }
    }
    out = out.slice(0, hit.index) + out.slice(end);
  }
  return out;
}
