import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckPlugin, PagePassResult } from '@smokejumper/core';
import type { ChecksConfig } from '@smokejumper/spec';
import { keyboard } from '../src/keyboard';
import { createEnv, type Env, type RunOptions } from './helpers';

let env: Env;
beforeAll(async () => {
  env = await createEnv();
});
afterAll(async () => env.close());

const run = (page: string, extra: Partial<RunOptions> = {}) => env.run({ path: `/keyboard-${page}.html`, checks: [keyboard], ...extra });
const found = (out: PagePassResult) => out.findings.map((f) => [f.details?.ruleId, f.selector]);
const clean = (out: PagePassResult) => ({ findings: found(out), warnings: out.warnings, capped: out.page.capped });
const nothing = { findings: [], warnings: [], capped: undefined };

describe('keyboard: unreachable', () => {
  it('reports each thing a mouse can press and Tab cannot reach', async () => {
    const out = await run('unreachable');

    expect(found(out)).toEqual([
      ['unreachable', '#by-attribute'],
      ['unreachable', '#by-listener'],
      ['unreachable', '#by-role'],
      ['unreachable', '#by-property'],
      ['unreachable', '#icon-only'],
    ]);
    expect(out.findings.map((f) => f.message)).toContain('A mouse can use "Save draft" (#by-attribute) and the Tab key cannot reach it');
    expect(out.findings.every((f) => f.checkId === 'keyboard' && f.severity === 'medium' && !f.gating)).toBe(true);
    expect(out.findings[0]!.target).toBe('unreachable #by-attribute');
    expect(out.warnings).toEqual([]);
  });

  it('says nothing of controls Tab reaches, of hidden and disabled ones, or of what may be handled by arrow keys', async () => {
    expect(clean(await run('reachable'))).toEqual(nothing);
  });
});

describe('keyboard: invisible-focus', () => {
  it('reports each control that looks the same with and without focus', async () => {
    expect(found(await run('invisible-focus'))).toEqual([
      ['invisible-focus', '#no-outline'],
      ['invisible-focus', '#reset'],
      ['invisible-focus', '#same-colour'],
    ]);
  });

  it('says nothing of focus that shows, however it shows', async () => {
    expect(clean(await run('visible-focus'))).toEqual(nothing);
  });
});

describe('keyboard: focus-trap', () => {
  it('reports the elements Tab goes round in when others are never reached', async () => {
    const out = await run('trap');

    expect(found(out)).toEqual([['focus-trap', '#first']]);
    expect(out.findings[0]!.message).toBe('The Tab key stays inside "First of the widget" (#first) and "Last of the widget" (#last), and cannot get to 3 other controls');
    expect(out.findings[0]!.details).toMatchObject({ elements: ['#first', '#last'], missed: 3 });
  });

  it('reports a trap at the end of a page, though Tab had reached the rest before it', async () => {
    const out = await run('trap-last');

    expect(found(out)).toEqual([['focus-trap', '#first']]);
    expect(out.findings[0]!.details).toMatchObject({ elements: ['#first', '#last'], missed: 2 });
  });

  it('reports a text field that does not let Tab leave', async () => {
    expect(found(await run('trap-field'))).toEqual([['focus-trap', '#code']]);
  });

  it('says nothing of fields with several parts, frames, players or roving groups', async () => {
    expect(clean(await run('no-trap'))).toEqual(nothing);
  });

  it('says nothing of a page with an open dialog', async () => {
    expect(clean(await run('dialog'))).toEqual(nothing);
  });

  it('says nothing when Shift+Tab leads out', async () => {
    expect(clean(await run('one-way'))).toEqual(nothing);
  });
});

describe('keyboard', () => {
  it('leaves focus and every scroll position as it found them, and presses no key but Tab', async () => {
    let after: unknown;
    const spy: CheckPlugin = {
      id: 'vitals',
      listener: false,
      needsPage: false,
      create: () => ({
        setup: async () => {},
        collect: async () => {},
        evaluate: async () => [],
        probe: async (page) => {
          after = await page.evaluate(() => ({
            focus: document.activeElement?.id,
            page: window.scrollY,
            box: document.getElementById('box')!.scrollTop,
            keys: [...new Set((window as unknown as { keys: string[] }).keys)].sort(),
            clicks: (window as unknown as { clicks: number }).clicks,
          }));
          return { findings: [] };
        },
      }),
    };

    await env.run({ path: '/keyboard-restore.html', checks: [keyboard, spy] });

    expect(after).toEqual({ focus: 'start', page: 40, box: 30, keys: ['Tab'], clicks: 0 });
  });

  it('lists ten findings of a rule and says what it did not get to', async () => {
    const out = await run('long');

    expect(found(out)).toEqual(Array.from({ length: 10 }, (_, i) => ['unreachable', `#d${i + 1}`]));
    expect([...(out.page.capped ?? [])].sort()).toEqual(['focus-trap', 'invisible-focus', 'unreachable']);
    expect(out.warnings).toEqual([]);
  });

  it('marks the rule capped once a page has more unseen focus than it takes pictures for', async () => {
    const out = await run('quiet');

    expect(found(out)).toEqual(Array.from({ length: 10 }, (_, i) => ['invisible-focus', `#b${i + 1}`]));
    expect(out.page.capped).toEqual(['invisible-focus']);
  });

  it('takes no finding from a page that answers in another shape', async () => {
    const out = await run('tampered');

    expect(clean(out)).toEqual({ findings: [], warnings: ['check keyboard could not use the page: the page gave an answer of another shape'], capped: ['keyboard'] });
  });

  it('stops when focus sends the page elsewhere', async () => {
    const out = await run('leaves');

    expect(clean(out)).toMatchObject({ findings: [], warnings: [] });
    expect([...(out.page.capped ?? [])].sort()).toEqual(['focus-trap', 'invisible-focus']);
  });

  it('runs at the widest screen of a page only', async () => {
    const narrow = await run('unreachable', { width: 375, perf: { widest: false } as never });
    const widest = await run('unreachable', { width: 375, perf: { widest: true } as never });

    expect(clean(narrow)).toEqual(nothing);
    expect(found(widest)).toHaveLength(5);
  });

  it('keeps a finding the spec ignores, marked as ignored', async () => {
    const checksConfig: ChecksConfig = { keyboard: { ignore: [{ pattern: '#by-role', reason: 'known' }] } };

    const out = await run('unreachable', { checksConfig });

    expect(out.findings.filter((f) => f.suppressedBy !== undefined).map((f) => f.selector)).toEqual(['#by-role']);
    expect(out.findings).toHaveLength(5);
  });
});
