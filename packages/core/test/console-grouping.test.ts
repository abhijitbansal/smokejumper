/**
 * One cause, one row (D527): a console message that names the address of the page it was written on is the same problem on
 * every page. The fingerprint of each finding and every saved `ignore` entry stay.
 */
import { describe, expect, it } from 'vitest';
import { groupKey } from '../src/index';
import { build, raw, type Raw } from './report-builder-helpers';

const ORIGIN = 'http://localhost:3100';

/** A `console.error` as the console check writes it, on the page `path`. */
function logged(path: string, text: string, over: Partial<Raw> = {}): Raw {
  const [route = path] = path.split(/[?#]/);
  return raw({ checkId: 'console', severity: 'medium', route, url: `${ORIGIN}${path}`, target: `console.error:${text.replace(/\d+/g, 'N').slice(0, 200)}`, message: `console.error: ${text}`, ...over });
}
const insecure = (path: string, file: string): Raw =>
  logged(path, `Mixed Content: The page at '${ORIGIN}${path}' was loaded over HTTPS, but requested an insecure stylesheet '${file}'. This request has been blocked; the content must be served over HTTPS.`);

const keysOf = (raws: Raw[]): Array<string | undefined> => build(raws).findings.map((f) => f.groupKey);
const distinct = (raws: Raw[]): number => new Set(keysOf(raws)).size;

describe('groupKey of a console message', () => {
  it('is one for a message that names its own page, on pages with short, long and queried addresses', () => {
    const paths = ['/', '/shop', `/shop/${'long-name-'.repeat(12)}end`, '/find?q=red%20shoes&page=2'];
    const raws = paths.map((path) => insecure(path, 'http://fonts.example/css?family=Abel'));
    expect(build(raws).findings).toHaveLength(4);
    expect(distinct(raws)).toBe(1);
  });

  it('keeps two files apart, also when both are asked for on the same pages', () => {
    const raws = ['/', '/shop'].flatMap((path) => [insecure(path, 'http://fonts.example/one.css'), insecure(path, 'http://fonts.example/two.css')]);
    expect(distinct(raws)).toBe(2);
  });

  it('keeps messages apart that name another page than their own', () => {
    expect(distinct([logged('/', `cannot open ${ORIGIN}/orders`), logged('/shop', `cannot open ${ORIGIN}/basket`)])).toBe(2);
  });

  it('does not take the start page for the beginning of a longer address', () => {
    const [key] = keysOf([logged('/', `cannot open ${ORIGIN}/orders`)]);
    expect(key).toBe(groupKey('console', `console.error:cannot open ${ORIGIN}/orders`));
  });

  it('keeps an exception and a logged text with the same words apart', () => {
    const text = `no data for ${ORIGIN}/shop`;
    expect(distinct([logged('/shop', text), logged('/shop', text, { target: `exception:${text}`, message: `Uncaught exception: ${text}` })])).toBe(2);
  });

  it('leaves the fingerprint alone and keeps the key of before beside the new one', () => {
    const one = insecure('/shop', 'http://fonts.example/one.css');
    const [f] = build([one]).findings;
    expect(f!.details!['oldGroupKey']).toBe(groupKey('console', one.target));
    expect(f!.groupKey).not.toBe(groupKey('console', one.target));
  });

  it('changes nothing for a message that does not name its page', () => {
    const [f] = build([logged('/shop', 'Cart sync failed for item 42')]).findings;
    expect([f!.groupKey, f!.details?.['oldGroupKey']]).toEqual([groupKey('console', 'console.error:Cart sync failed for item N'), undefined]);
  });

  it('joins the message of a page that refuses it with that of one that does not', () => {
    const text = (path: string): string => `no answer for ${ORIGIN}${path}`;
    const lowered = logged('/b', text('/b'), { gating: false, message: `console.error: ${text('/b')} (not gating: written by an embedded frame of https://ads.example, another site, not by this page)` });
    expect(distinct([logged('/a', text('/a')), lowered])).toBe(1);
  });
});
