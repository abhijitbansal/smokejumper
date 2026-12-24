/**
 * "On this page only" covers every member of the card on the route on screen (D413, D472), so that a card of six fields is
 * gone after one choice. The function is the page script's own text; the clicks run in report-page-members.browser.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { IGNORE_PURE_PART } from '../src/html/script-ignore';

interface Member {
  id: string;
  route: string;
  off?: true;
}

const pageOf = new Function(`${IGNORE_PURE_PART}\n return (members, shown) => igPageOf(members, shown);`)() as (members: Member[], shown: Member) => string[];
const at = (id: string, route: string, off?: true): Member => ({ id, route, ...(off === undefined ? {} : { off }) });

describe('the ids that Ignore on this page takes', () => {
  it('are those of every member of the card on the route on screen, and of no other route', () => {
    const members = [at('aaaaaaaaaaaa', '/shop'), at('bbbbbbbbbbbb', '/bag'), at('cccccccccccc', '/shop')];
    expect(pageOf(members, members[2]!)).toEqual(['aaaaaaaaaaaa', 'cccccccccccc']);
  });

  it('leave out a member that gets no Ignore button, and name an id once', () => {
    const members = [at('aaaaaaaaaaaa', '/shop'), at('bbbbbbbbbbbb', '/shop', true), at('aaaaaaaaaaaa', '/shop')];
    expect(pageOf(members, members[0]!)).toEqual(['aaaaaaaaaaaa']);
  });

  it('are the one finding of a card of one', () => {
    const only = at('aaaaaaaaaaaa', '/shop');
    expect(pageOf([only], only)).toEqual(['aaaaaaaaaaaa']);
  });
});
