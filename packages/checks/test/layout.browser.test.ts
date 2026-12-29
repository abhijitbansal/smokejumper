/**
 * The `layout` check, on fixture pages at 375 x 812: each rule has a page that triggers it, and each of its exclusions a page
 * that must stay quiet. A quiet page has a control beside it that does fire, so the silence means something.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckPlugin } from '@smokejumper/core';
import { respond } from '../../../test/helpers/static-server';
import { consoleCheck, layout } from '../src/index';
import { createEnv, type Env } from './helpers';

/** A page whose CSP refuses a `style` attribute, with buttons that take no clicks under a fixed bar. */
const STRICT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="style-src 'self'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/strict.css"></head><body><main><h1>Page</h1><button id="by-script">Set by a script</button><button id="by-sheet">Set by a sheet</button></main><div class="bar">Offer</div><script>document.getElementById('by-script').style.pointerEvents = 'none';</script></body></html>`;
const STRICT_CSS = 'body{margin:0}.bar{position:fixed;left:0;right:0;bottom:0;height:160px;background:#222;color:#fff;z-index:2}button{position:fixed;left:20px;right:20px;height:40px;border:0;background:#fc0;color:#000}#by-script{bottom:20px}#by-sheet{bottom:80px;pointer-events:none}';

describe('layout check on a page whose CSP refuses style attributes', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: { '/strict.html': respond.html(STRICT), '/strict.css': respond.text(200, STRICT_CSS, 'text/css') } });
  });
  afterAll(() => env.close());

  it('puts each button back as it was and writes no error of its own in the console', async () => {
    let styles: Array<string | null> = [];
    // reads the page after `layout` did
    const after = {
      id: 'probe',
      listener: false,
      create: () => ({
        async setup() {},
        async collect(page: { evaluate<T>(run: () => T): Promise<T> }) {
          styles = await page.evaluate(() => Array.from(document.querySelectorAll('button'), (button) => button.getAttribute('style')));
        },
        evaluate: async () => [],
      }),
    } as unknown as CheckPlugin;
    const r = await env.run({ path: '/strict.html', width: 375, checks: [layout, consoleCheck, after] });
    // the bar is over both buttons, so both were read with their clicks on
    expect(r.findings.map((f) => [f.checkId, f.details?.['ruleId'], f.details?.['count']])).toEqual([['layout', 'covered', 2]]);
    expect(styles).toEqual(['pointer-events: none;', null]);
  });
});

describe('layout check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: { '/api/none': respond.json(200, { items: [], total: 0 }), '/api/settings': respond.json(200, { currency: 'EUR' }) } });
  });
  afterAll(() => env.close());

  const run = async (page: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => {
    const r = await env.run({ path: `/layout/${page}.html`, width: 375, checks: [layout], ...extra });
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
    return r.findings;
  };
  const found = async (page: string) => (await run(page)).map((f) => [f.details?.['ruleId'], f.selector]);

  describe('covered', () => {
    it('reports a fixed banner over the only button, once, and never fails the run', async () => {
      const findings = await run('trigger-banner');
      expect(findings.map((f) => [f.checkId, f.severity, f.gating, f.target, f.selector])).toEqual([['layout', 'medium', false, 'covered:div.banner', 'div.banner']]);
      expect(findings[0]!.message).toBe('div.banner covers "Start a project" at 375px');
      expect(findings[0]!.details).toEqual({ ruleId: 'covered', viewportWidth: 375, covered: ['Start a project'], count: 1 });
    });

    it('says nothing of plain text under a box that a button closes: it is read once the box is gone', async () => {
      expect(await found('clean-closable-over-text')).toEqual([]);
    });

    it('still reports a control under such a box, and counts no plain text with it', async () => {
      const findings = await run('trigger-closable-over-button');
      expect(findings.map((f) => [f.selector, f.details?.['covered'], f.details?.['count']])).toEqual([['div.banner', ['Start a project'], 1]]);
    });

    it.each([
      ['a cookie banner that is accepted, over a button of a page too short to scroll it clear', 'clean-dismiss-over-button'],
      ['a chat box with a close button', 'clean-dismiss-chat'],
      ['a popup that a link with no address declines', 'clean-dismiss-link'],
    ])('says nothing of %s', async (_name, page) => {
      expect(await found(page)).toEqual([]);
    });

    it('still reports such a box over a pinned button, which nothing the visitor scrolls frees', async () => {
      const findings = await run('trigger-dismiss-over-pinned');
      expect(findings.map((f) => [f.selector, f.details?.['covered']])).toEqual([['div.banner', ['Start a project']]]);
    });

    it('takes no link that leads elsewhere for a way to close, whatever its words', async () => {
      expect(await found('trigger-closing-link')).toEqual([['covered', 'div.foot']]);
    });

    it('says nothing of a sticky toolbar over a button that a scrolling body brings clear', async () => {
      expect(await found('clean-toolbar-body-scrolls')).toEqual([]);
    });

    it('reports a bar over the last button of a scrolling body, which no scrolling frees (control of the above)', async () => {
      expect(await found('trigger-bar-body-scroll-end')).toEqual([['covered', 'div.bar']]);
    });

    it('reports plain text under a box whose only button is hidden (control of the closable exclusion)', async () => {
      expect(await found('trigger-hidden-close')).toEqual([['covered', 'div.banner']]);
    });

    // a hit test at the corners of a round button, or anywhere on one that takes no clicks, finds what is behind it
    it('says nothing of a background that lies under a round button or one that takes no clicks', async () => {
      expect(await found('clean-background-under-button')).toEqual([]);
    });

    it('still reports the same box painted over such a button', async () => {
      expect(await found('trigger-over-round-button')).toEqual([['covered', 'div.bar']]);
    });

    it('reports a fixed banner over a sticky button bar, which never scrolls clear', async () => {
      expect(await found('trigger-banner-over-sticky')).toEqual([['covered', 'div.banner']]);
    });

    it('reports a fixed side bar over the text beside it, which no scrolling uncovers', async () => {
      const findings = await run('trigger-side-bar');
      expect(findings.map((f) => [f.selector, f.details?.['count']])).toEqual([['div.side', 4]]);
      expect(findings[0]!.details!['covered']).toEqual(['Line one', 'Line two', 'Line three']);
    });

    it.each([
      ['a header across the top, a fifth of the height at most', 'clean-top-bar'],
      ['a dialog that says aria-modal', 'clean-modal'],
      ['a see-through backdrop over the whole screen', 'clean-backdrop'],
      ['a bottom bar over the middle of a long page, which scrolls clear', 'clean-scrolls-clear'],
      ['text less than half inside the screen', 'clean-half-out'],
      ['a box with nothing drawn on it', 'clean-see-through'],
      ['a box smaller than 40 px', 'clean-small-box'],
      ['a hidden box', 'clean-hidden-box'],
      ['a transparent iframe in a box with nothing drawn on it', 'clean-see-through-frame'],
      ['a gradient that fades to nothing', 'clean-fading-gradient'],
      ['a dialog over a backdrop made see-through by its opacity', 'clean-opacity-backdrop'],
    ])('says nothing of %s', async (_name, page) => {
      expect(await found(page)).toEqual([]);
    });

    it.each([
      ['an iframe with a background', 'trigger-painted-frame'],
      ['a gradient with no see-through stop', 'trigger-solid-gradient'],
    ])('reports %s over the button (control of the exclusion)', async (_name, page) => {
      expect(await found(page)).toEqual([['covered', 'div.layer']]);
    });

    it('reports a top bar that is a third of the screen high (control of the header exclusion)', async () => {
      expect(await found('trigger-tall-top-bar')).toEqual([['covered', 'div.bar']]);
    });
  });

  describe('spills', () => {
    it('reports cards whose button reaches into the next card, once for the kind', async () => {
      const findings = await run('trigger-spills');
      expect(findings.map((f) => [f.target, f.severity, f.gating])).toEqual([['spills:div.card:nth-of-type(1)', 'medium', false]]);
      expect(findings[0]!.details).toEqual({ ruleId: 'spills', viewportWidth: 375, past: 30, sameKind: 1 });
      expect(findings[0]!.message).toBe('Content of div.card:nth-of-type(1) reaches 30px past it into the block that follows, at 375px (and 1 more like it)');
    });

    it('reports a column whose text reaches into the column beside it', async () => {
      expect(await found('trigger-spills-beside')).toEqual([['spills', 'div.column:nth-of-type(1)']]);
    });

    it('reports a floated column whose text reaches into the column beside it (control of the float exclusion)', async () => {
      expect(await found('trigger-spills-floats')).toEqual([['spills', 'div.column:nth-of-type(1)']]);
    });

    it('reports padded inline links with a background, which is drawn into the next line (control of the bare link exclusion)', async () => {
      expect((await run('trigger-spills-padded-links')).map((f) => [f.details?.['ruleId'], f.details?.['sameKind']])).toEqual([['spills', 1]]);
    });

    it.each([
      ['padded inline links with nothing drawn round them', 'clean-spills-padded-links'],
      ['a box that clips what is too much', 'clean-spills-clipped'],
      ['content placed out of the flow', 'clean-spills-absolute'],
      ['a transformed block', 'clean-spills-transformed'],
      ['content 8 px past its block or less', 'clean-spills-little'],
      ['content that reaches no next block', 'clean-spills-no-neighbour'],
      ['content pulled out by a negative margin on purpose', 'clean-spills-negative-margin'],
      ['a large heading whose line height is tighter than its letters', 'clean-spills-tight-heading'],
      ['a float that sticks out of its wrapper, as floats do', 'clean-spills-float'],
      ['a next block that is absolutely positioned', 'clean-spills-next-absolute'],
      ['a next block that is hidden', 'clean-spills-next-hidden'],
    ])('says nothing of %s', async (_name, page) => {
      expect(await found(page)).toEqual([]);
    });
  });

  describe('empty', () => {
    it('reports a page that got empty lists and shows nothing, and never fails the run', async () => {
      const findings = await run('trigger-empty');
      expect(findings).toMatchObject([{ checkId: 'layout', severity: 'medium', gating: false, selector: 'main', target: 'empty:GET /api/none', details: { ruleId: 'empty', calls: ['GET /api/none'] } }]);
      expect(findings[0]?.message).toBe('main shows nothing below its headings and controls: GET /api/none answered 200 with an empty list, and the page does not say so');
    });

    it.each([
      ['a page that says there is nothing', 'clean-empty-said'],
      ['a page that shows other content', 'clean-empty-elsewhere'],
      ['a page whose data holds no list', 'clean-empty-no-list'],
      ['a form', 'clean-empty-form'],
      ['a list drawn as buttons', 'clean-empty-cards'],
      ['a list of titles', 'clean-empty-headings'],
    ])('says nothing of %s', async (_name, page) => {
      expect(await found(page)).toEqual([]);
    });

    it('is suppressed by a selector of the main part', async () => {
      const [finding] = await run('trigger-empty', { checksConfig: { layout: { ignore: [{ pattern: 'main', reason: 'an empty shop is fine here' }] } } as never });
      expect(finding?.suppressedBy).toMatchObject({ pattern: 'main' });
    });
  });

  it('lists ten findings of a rule and says that the list is cut', async () => {
    const r = await env.run({ path: '/layout/trigger-spills-many.html', width: 375, checks: [layout] });
    expect(r.findings).toHaveLength(10);
    expect(r.page.capped).toEqual(['layout']);
  });

  it('turns a page it cannot read into a warning, not into a check that did not complete', async () => {
    const r = await env.run({ path: '/layout/clean-unreadable.html', width: 375, checks: [layout] });
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining('layout could not read the page')]);
    expect(r.page.incomplete).toBeUndefined();
    expect(r.page.capped).toEqual(['layout']);
  });

  it('keeps a finding that checks.layout.ignore names, suppressed', async () => {
    const findings = await run('trigger-banner', { checksConfig: { layout: { ignore: [{ pattern: '.banner', reason: 'on purpose' }] } } });
    expect(findings.map((f) => [f.target, f.suppressedBy?.reason])).toEqual([['covered:div.banner', 'on purpose']]);
  });
});
