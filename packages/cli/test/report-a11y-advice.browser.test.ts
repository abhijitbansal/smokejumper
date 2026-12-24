/**
 * What "What to do" says, done: the accessibility check runs on a page, the change that the sentence names is made to that page,
 * and the check runs again. The arithmetic of a suggested colour says nothing of what the browser paints, so only this shows
 * that the advice works.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a11y } from '@smokejumper/checks';
import { whatToDo } from '@smokejumper/report';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { createEnv, type Env } from '../../checks/test/helpers';

describe('the advice of an accessibility card, followed in a browser', () => {
  let env: Env;
  let server: TestServer;
  let dir: string;
  let made = 0;
  beforeAll(async () => {
    dir = await makeTempDir('sj-advice-');
    server = await startServer({ dir });
    env = await createEnv();
  });
  afterAll(async () => {
    await env.close();
    await server.close();
  });

  /** The findings of `rule` on a page with this body. */
  async function faults(rule: string, body: string): Promise<{ selector?: string; todo: string }[]> {
    made += 1;
    const name = `page-${made}.html`;
    await writeFile(join(dir, name), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body style="background:#fff">${body}</body></html>`);
    const result = await env.run({ path: `/${name}`, checks: [a11y], server });
    expect(result.warnings).toEqual([]);
    return result.findings.filter((f) => f.details?.ruleId === rule).map((f) => ({ selector: f.selector, todo: whatToDo('a11y', rule, f.details) }));
  }

  /** The one sentence of `rule` on the page; the page must have the fault, or nothing is proven. */
  async function sentenceFor(rule: string, body: string): Promise<string> {
    const found = await faults(rule, body);
    expect(found.length, `the page before the change must break ${rule}`).toBeGreaterThan(0);
    return found[0]!.todo;
  }

  const named = (todo: string, pattern: RegExp): string => {
    const match = pattern.exec(todo);
    expect(match, todo).not.toBeNull();
    return match![1]!;
  };

  it('a colour it names passes when it is set', async () => {
    const page = (color: string): string => `<main><h1>t</h1><p style="color:${color}">Faint text on white</p></main>`;
    const colour = named(await sentenceFor('color-contrast', page('#aaaaaa')), /Change its color to (#[0-9a-f]{6}),/);
    expect(await faults('color-contrast', page(colour))).toEqual([]);
  });

  it('a background it names under white text passes when it is set', async () => {
    const page = (background: string): string => `<main><h1>t</h1><button style="color:#ffffff;background-color:${background}">Pay now</button></main>`;
    const colour = named(await sentenceFor('color-contrast', page('#00a8cc')), /Change the background-color to (#[0-9a-f]{6}),/);
    expect(await faults('color-contrast', page(colour))).toEqual([]);
  });

  it.each<[string, (on: boolean) => string]>([
    ['its own', (on) => `<main><h1>t</h1><p style="color:#000000;${on ? 'opacity:.5' : ''}">Muted text</p></main>`],
    ['that of the box around it', (on) => `<main><h1>t</h1><div style="${on ? 'opacity:.6' : ''}"><p style="color:#333333">Muted text</p></div></main>`],
  ])('where the opacity is %s, it names no colour, and raising the opacity passes', async (_whose, page) => {
    const todo = await sentenceFor('color-contrast', page(true));
    expect(todo).toContain('raise the opacity');
    expect(todo).not.toContain('Change its color');
    expect(await faults('color-contrast', page(false))).toEqual([]);
  });

  // under these, a shade set as `color` can lower what shows (a blend mode `difference` does it to a readable grey)
  it.each<[string, string, string]>([
    ['a blend mode', 'mix-blend-mode:difference', 'A blend mode'],
    ['a filter', 'filter:brightness(1.6)', 'A filter'],
    ['a colour animation', 'animation:tint 60s infinite', 'A running colour animation'],
  ])('where %s paints the text, it names no colour', async (_what, style, cause) => {
    const todo = await sentenceFor('color-contrast', `<style>@keyframes tint{from{color:#aaaaaa}to{color:#999999}}</style><main><h1>t</h1><p style="color:#aaaaaa;${style}">Painted text</p></main>`);
    expect(todo).toContain(`${cause} on it or around it changes what shows, so no colour is named`);
    expect(todo).not.toMatch(/#[0-9a-f]{6}/);
  });

  it('says to lighten a dark text on a dark grey, and lightening it passes while black does not', async () => {
    const page = (color: string): string => `<main><h1 style="color:#000000">t</h1><p style="color:${color};background:#444444;opacity:.99">Dim text</p></main>`;
    expect(await sentenceFor('color-contrast', page('#252525'))).toContain('lighten the text');
    expect(await faults('color-contrast', page('#000000'))).toHaveLength(1);
    expect(await faults('color-contrast', page('#eeeeee'))).toEqual([]);
  });

  const tabs = (between: string): string =>
    `<main><h1>t</h1><ul role="tablist"><li ${between}><a role="tab" href="#a" aria-selected="true">One</a></li><li ${between}><a role="tab" href="#b">Two</a></li></ul></main>`;
  const main = (inner: string): string => `<main><h1>t</h1>${inner}</main>`;

  // [rule, the page with the fault, the words of the sentence that name the change, the page with that change made]
  it.each<[string, string, string, string]>([
    ['aria-required-parent', tabs(''), 'give that one role="presentation"', tabs('role="presentation"')],
    ['aria-required-children', tabs(''), 'give that one role="presentation"', tabs('role="presentation"')],
    ['label-content-name-mismatch', main('<a href="#x" aria-label="More">Read the report</a>'), 'best at its start', main('<a href="#x" aria-label="Read the report, more">Read the report</a>')],
    ['label-content-name-mismatch', main('<a href="#x" aria-label="More">Read the report</a>'), 'remove the aria-label', main('<a href="#x">Read the report</a>')],
    ['presentation-role-conflict', main('<ul role="none" aria-atomic="true"><li>One</li></ul>'), 'Remove role="none"', main('<ul aria-atomic="true"><li>One</li></ul>')],
    ['landmark-no-duplicate-banner', '<header>One</header><header>Two</header><main><h1>t</h1></main>', 'inside a <section>', '<header>One</header><section><header>Two</header></section><main><h1>t</h1></main>'],
    ['landmark-banner-is-top-level', main('<div role="banner">Banner</div>'), 'Move the banner out', `<div role="banner">Banner</div>${main('')}`],
    ['aria-allowed-role', main('<ul role="navigation"><li>One</li></ul>'), 'Remove the role attribute', main('<ul><li>One</li></ul>')],
    ['tabindex', main('<a href="#x" tabindex="3">One</a>'), 'Set tabindex to 0', main('<a href="#x" tabindex="0">One</a>')],
  ])('%s: the change it names mends the page', async (rule, broken, words, mended) => {
    expect(await sentenceFor(rule, broken)).toContain(words);
    expect(await faults(rule, mended)).toEqual([]);
  });

  it('where a fill colour paints the text, it names no colour, and darkening the fill passes while a new color would not', async () => {
    const page = (color: string, fill: string): string => `<main><h1>t</h1><p style="color:${color};-webkit-text-fill-color:${fill}">Painted text</p></main>`;
    const todo = await sentenceFor('color-contrast', page('#000000', '#aaaaaa'));
    expect(todo).toContain('darken the fill colour');
    expect(await faults('color-contrast', page('#222222', '#aaaaaa'))).toHaveLength(1);
    expect(await faults('color-contrast', page('#000000', '#333333'))).toEqual([]);
  });
});
