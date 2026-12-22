/** The Ignore button of a card and the bar that builds the command (D413). */
import { describe, expect } from 'vitest';
import { fc, it } from '@fast-check/vitest';
import type { Finding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import { COPY } from '../src/html/copy';
import { IGNORE_PURE_PART } from '../src/html/script-ignore';
import { findingItem } from '../src/html/tab-findings';
import { finding, report, tab, textOf } from './helpers';
import { ID_A, ID_B, memberOn, membersReport, shownMarkup } from './members-shared';

interface Cleaned {
  text: string;
  dropped: boolean;
}
/** The functions as the page runs them: the text of the script part, with no page around it. */
const pure = new Function(`${IGNORE_PURE_PART}\n return { clean: igCleanReason, command: igCommandOf };`)() as {
  clean(text: string): Cleaned;
  command(page: string[], every: string[], run: string, reason: string): string;
};

const cardOf = (findings: Finding[]): string => {
  const ctx = buildCtx(membersReport(findings), {});
  return findingItem(ctx, ctx.groups[0]!);
};
const ONE = finding({ id: ID_A, groupKey: 'e'.repeat(64) });

describe('the Ignore control of a card', () => {
  it.each([
    ['a crawl of a site that is not the project', { anonymous: true as const }],
    ['a crawl with no config', { config: { file: null, settings: [{ key: 'baseURL', value: 'http://x', state: 'set' as const }], flags: [], env: [] } }],
  ])('is not offered in the report of %s, which reads no ignore file', (_name, over) => {
    const base = membersReport([ONE]);
    const html = renderHtml({ ...base, run: { ...base.run, ...over } });
    expect([html.includes('<div class="ig" data-ignore'), html.includes('<div class="ig-bar')]).toEqual([false, false]);
  });

  it('is offered when the report names no file and does not say there was none', () => {
    const base = membersReport([ONE]);
    const html = renderHtml({ ...base, run: { ...base.run, config: { file: null, settings: [], flags: [], env: [] } } });
    expect([html.includes('<div class="ig" data-ignore'), html.includes('<div class="ig-bar')]).toEqual([true, true]);
  });

  it('is a button that waits for the script, with both choices and the removal', () => {
    const card = cardOf([ONE]);
    expect(card).toContain('<div class="ig" data-ignore hidden>');
    expect(card).toContain('<button type="button" data-ig="open" aria-expanded="false">Ignore</button>');
    expect(card).toContain('<button type="button" data-ig="page">On this page only</button>');
    expect(card).toContain('<button type="button" data-ig="all">Everywhere</button>');
    expect(card).toContain('<button type="button" data-ig="remove" hidden>Remove from the list</button>');
  });

  it('sits outside the blocks that a filter swaps', () => {
    const card = cardOf([memberOn('a'), memberOn('b')]);
    expect(shownMarkup(card.replace('<div class="ig" data-ignore hidden>', '<div class="ig" data-ignore>'))).toContain('data-ig="open"');
    expect(card.match(/data-ig="open"/g)).toHaveLength(1);
  });

  it.each([
    ['a finding ignored already', { status: 'suppressed', gating: false, suppression: { pattern: 'x', reason: 'y' } }],
    ['a page that did not load', { source: 'page', details: { kind: 'unreachable' } }],
    ['an id that is not 12 hex characters', { id: 'abc; rm -rf ~' }],
    ['an id of 13 hex characters', { id: 'aaaaaaaaaaaaa' }],
    ['an id in capitals', { id: 'AAAAAAAAAAA1' }],
  ] as const)('is not offered for %s', (_what, over) => {
    expect(cardOf([finding({ groupKey: 'e'.repeat(64), ...over } as Partial<Finding>)])).not.toContain('data-ig=');
  });

  it('tells a reader of a page that did not load to use exclude', () => {
    const card = cardOf([finding({ source: 'page', details: { kind: 'unreachable' } })]);
    expect(textOf(card)).toContain(COPY.ignore.pageNote);
    expect(COPY.ignore.pageNote).toContain('exclude');
  });

  it.each([
    ['a secret in an address', { source: 'security', gating: false, details: { ruleId: 'secret-in-url' } }],
    ['a secret in a page', { source: 'security', gating: false, details: { ruleId: 'secret-in-page' } }],
    ['a page that scrolls sideways as a whole', { source: 'overflow', selector: 'html' }],
    ['an overflow with no element', { source: 'overflow', selector: undefined }],
    ['a journey that broke', { source: 'flow' }],
    ['a finding with no group key', { groupKey: undefined }],
  ] as const)('offers this page only for %s', (_what, over) => {
    const card = cardOf([finding({ id: ID_A, groupKey: 'e'.repeat(64), ...over } as Partial<Finding>)]);
    expect(card).toContain('data-ig="page"');
    expect(card).not.toContain('data-ig="all"');
  });

  it('offers Everywhere for an overflow of one element and for another security rule', () => {
    expect(cardOf([finding({ id: ID_A, groupKey: 'e'.repeat(64), selector: '.card' })])).toContain('data-ig="all"');
    expect(cardOf([finding({ id: ID_A, groupKey: 'e'.repeat(64), source: 'security', details: { ruleId: 'cookie-flags' } })])).toContain('data-ig="all"');
  });

  it('is there for a group in which only some pages are ignored already', () => {
    const ignored = memberOn('a', { status: 'suppressed', gating: false, suppression: { pattern: 'x', reason: 'y' } });
    expect(cardOf([ignored, memberOn('b')])).toContain('data-ig="open"');
  });
});

describe('the bar of the chosen findings', () => {
  const barOf = (over: Partial<Parameters<typeof report>[1]> = {}): string => {
    const html = tab(renderHtml(report([ONE], over)), 'findings');
    return /<div class="ig-bar no-print"[\s\S]*?<\/div>/.exec(html)![0];
  };

  it('waits hidden, is not printed, and holds a required reason of at most 200 characters', () => {
    expect(barOf()).toContain('<div class="ig-bar no-print" data-ig-bar data-run="20261203-120000-abcd" hidden>');
    expect(barOf()).toContain('<input id="ig-reason" type="text" maxlength="200" required autocomplete="off">');
    expect(barOf()).toContain('<label for="ig-reason">');
    expect(textOf(barOf())).toContain('The page cannot change your project, so paste this in the project’s folder. The next run then lists them under Ignored.');
  });

  it.each(['latest', '20261203-120000-abcd; rm -rf ~', '../20261203-120000-abcd', ''])('carries no run id that the tool could not have made: %s', (id) => {
    const run = { ...report([ONE]).run, id };
    expect(barOf({ run })).toContain('<div class="ig-bar no-print" data-ig-bar hidden>');
    expect(barOf({ run })).not.toContain('data-run');
  });

  it('is not there when no card can be ignored', () => {
    expect(renderHtml(report([finding({ source: 'page', details: { kind: 'unreachable' } })]))).not.toContain('data-ig-bar data-run');
  });
});

/** What may stand between the double quotes of the command: nothing that sh, zsh, PowerShell or cmd reads. */
const SAFE = /^[\p{L}\p{M}\p{Nd} .,:;()\-_/+=#?']*$/u;

describe('the reason as typed text in a shell line', () => {
  it.each([
    ['"; rm -rf ~ #', '; rm -rf #', true],
    ['$(x)', '(x)', true],
    ['`id` run', 'id run', true],
    ['%PATH% here', 'PATH here', true],
    ['done!!', 'done', true],
    ['one\ntwo\r\n\tthree', 'one two three', false],
    ['известная проблема, принято', 'известная проблема, принято', false],
    ['यह ठीक है', 'यह ठीक है', false],
    ['a “quoted” word – dash', 'a quoted word dash', true],
    ['a\\b|c&d<e>f*g', 'abcdefg', true],
    ["  it's fine: (v2) #12?  ", "it's fine: (v2) #12?", false],
  ])('%j becomes %j', (typed, text, dropped) => {
    expect(pure.clean(typed)).toEqual({ text, dropped });
  });

  it('is cut at 200 characters after it is cleaned, without half a character', () => {
    expect(pure.clean(`${'"'.repeat(50)}${'a'.repeat(250)}`).text).toBe('a'.repeat(200));
    expect(pure.clean(`${'a'.repeat(199)}𠀋`).text).toBe('a'.repeat(199));
  });

  it.prop([fc.string({ unit: 'binary', maxLength: 300 })])('is safe whatever was typed', (typed) => {
    const { text } = pure.clean(typed);
    expect(text).toMatch(SAFE);
    expect(text.length).toBeLessThanOrEqual(200);
  });
});

describe('the command the page builds', () => {
  const RUN = '20261203-120000-abcd';

  it('names the single pages first, then those ignored everywhere, then the run and the reason', () => {
    expect(pure.command([ID_A], [ID_B], RUN, 'known')).toBe(`npx smokejumper ignore ${ID_A} --everywhere ${ID_B} --run ${RUN} --reason "known"`);
    expect(pure.command([], [ID_B], RUN, 'known')).toBe(`npx smokejumper ignore --everywhere ${ID_B} --run ${RUN} --reason "known"`);
    expect(pure.command([ID_A, ID_B], [], RUN, 'known')).toBe(`npx smokejumper ignore ${ID_A} ${ID_B} --run ${RUN} --reason "known"`);
  });

  it('leaves out an id and a run id that are not of the tool', () => {
    expect(pure.command(['$(x)', ID_A], ['a b'], 'x; rm -rf ~', 'known')).toBe(`npx smokejumper ignore ${ID_A} --reason "known"`);
  });

  it('is empty with no id or no reason', () => {
    expect(pure.command(['nope'], [], RUN, 'known')).toBe('');
    expect(pure.command([ID_A], [], RUN, '')).toBe('');
  });
});
