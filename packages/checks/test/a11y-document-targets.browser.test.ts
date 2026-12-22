import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
import { a11y } from '../src/index';
import { createEnv, type Env } from './helpers';

/**
 * Two pages that differ in everything but the document: no title, no language, no main landmark, no heading, a viewport that cannot be
 * zoomed, and a hidden body. A rule that is about the document gives the same target on both pages (so every page has one group key
 * for it); a rule about an element gives the element's own. `packages/cli/src/compare/scope.ts` classifies the rules by that, and
 * `packages/cli/test/compare-scope.test.ts` holds the table to the rules of axe.
 */
const head = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, user-scalable=no"></head>';
const pageWith = (body: string): string => `${head}<body aria-hidden="true">${body}</body></html>`;
/** The control needs a body that is not hidden: axe leaves out what is hidden from a screen reader, and so the images. */
const openPageWith = (body: string): string => `${head}<body>${body}</body></html>`;

describe('a11y: the target of a rule about the document is the same on every page', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        '/pixel.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>', 'image/svg+xml'),
        '/a11y/document-one.html': respond.html(pageWith('<img id="one" src="/pixel.svg"><p>first page</p>')),
        '/a11y/document-two.html': respond.html(pageWith('<div><img id="two" src="/pixel.svg"></div><p>second page, longer text</p>')),
        '/a11y/image-one.html': respond.html(openPageWith('<img id="one" src="/pixel.svg">')),
        '/a11y/image-two.html': respond.html(openPageWith('<div><img id="two" src="/pixel.svg"></div>')),
      },
    });
  });
  afterAll(() => env.close());

  const targetsOf = async (path: string): Promise<Map<string, string>> => {
    const r = await env.run({ path: `/a11y/${path}`, checks: [a11y] });
    return new Map(r.findings.map((f) => [String(f.details?.ruleId), f.target] as const));
  };

  it.each([
    ['document-title', 'document-title html'],
    ['html-has-lang', 'html-has-lang html'],
    ['landmark-one-main', 'landmark-one-main html'],
    ['page-has-heading-one', 'page-has-heading-one html'],
    ['aria-hidden-body', 'aria-hidden-body body'],
    ['meta-viewport', undefined],
  ])('%s has one target on two pages', async (rule, expected) => {
    const [one, two] = [await targetsOf('document-one.html'), await targetsOf('document-two.html')];
    expect(one.get(rule), `page one raised ${rule}`).toBeDefined();
    expect(two.get(rule)).toBe(one.get(rule));
    if (expected !== undefined) expect(one.get(rule)).toBe(expected);
  });

  it('image-alt (control) has another target on each page: it names the element', async () => {
    const [one, two] = [await targetsOf('image-one.html'), await targetsOf('image-two.html')];
    expect(one.get('image-alt'), 'page one raised image-alt').toBeDefined();
    expect(two.get('image-alt'), 'page two raised image-alt').toBeDefined();
    expect(two.get('image-alt')).not.toBe(one.get('image-alt'));
  });
});
