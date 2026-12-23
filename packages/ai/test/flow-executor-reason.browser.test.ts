import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executor } from './flow-executor-harness';

const page = (body: string): string => `<!doctype html><html lang="en"><title>t</title><body><main>${body}</main></body></html>`;
// made up, in the shape of a personal access token; joined here so that no scanner reads it as one
const TOKEN = ['ghp', 'a1B2c3D4e5F6g7H8i9J0a1B2c3D4e5F6g7H8'].join('_');

describe('a click with a whole-name match, and why a step is skipped', () => {
  let browser: Browser;
  let links: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const target = (name: string) => respond.html(page(`<h1>${name}</h1>`));
    links = await startServer({
      routes: {
        // a button whose name only holds the word comes first in the order the rules try
        '/exact': respond.html(page('<button>Copy api key</button><a href="/reference">api</a><a href="/building">Building APIs…</a>')),
        '/two': respond.html(page('<a href="/reference">api</a><a href="/building">api</a><button>Copy api key</button>')),
        '/partial': respond.html(page('<a href="/building">Building APIs…</a><a href="/keys">API keys</a>')),
        '/labels': respond.html(page('<label>Full name<input></label><label>Name<input id="n" oninput="this.after(\'typed here\')"></label>')),
        // what a reason says about an element is page text: what was typed into a field is not its name, and a token is masked
        '/fields': respond.html(page('<label>Notes A<textarea>typed by the visitor</textarea></label><label>Notes B<textarea>also typed</textarea></label>')),
        '/token': respond.html(page(`<button>Copy ${TOKEN}</button><button>Copy link</button>`)),
        // a heading says exactly the word that the button only holds
        '/save': respond.html(page('<h2>Save</h2><button onclick="this.after(\'Stored\')">Save changes</button>')),
        '/save-two': respond.html(page('<h2>Save</h2><button>Save changes</button><button>Save draft</button>')),
        // no control at all: the element that says exactly the word is taken over one that holds it
        '/text-only': respond.html(page('<span onclick="this.after(\'Opened\')">Help</span><p>Helpful notes</p>')),
        '/reference': target('Reference'),
        '/building': target('Building'),
        '/keys': target('Keys'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await links.close();
  });

  async function runLinks(url: string, step: string, expectation?: string) {
    const spec = parseSpec(
      `---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: f\n    steps: ['${step}']\n${expectation ? `    expect: '${expectation}'\n` : ''}status: approved\n---\n`,
      '/r/specs/shop.md',
      '/r',
    ).spec;
    const dir = await makeTempDir('sj-exact-');
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await blockNonLoopback(context);
    const first = await context.newPage();
    const result = await executor(dir, null).run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: links.url, setPhase: () => undefined, runDir: '/unused' });
    await context.close();
    return { result, dir };
  }

  it('clicks the one element whose whole name is the quoted word, and caches it as a whole-name match', async () => {
    const { result, dir } = await runLinks('/exact', 'Click "api"', 'goes to /reference');
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    const file = JSON.parse(await readFile(join(dir, 'shop.json'), 'utf8')) as { entries: Record<string, { kind: string; actions?: unknown[] }> };
    const cached = Object.values(file.entries).find((e) => e.kind === 'step');
    expect(cached?.actions).toEqual([{ kind: 'click', target: { role: 'link', name: 'api', exact: true } }]);
  });

  it('clicks the button that holds the name, not the heading that says exactly the name', async () => {
    const { result, dir } = await runLinks('/save', 'Click "Save"', 'shows "Stored"');
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    const file = JSON.parse(await readFile(join(dir, 'shop.json'), 'utf8')) as { entries: Record<string, { kind: string; actions?: unknown[] }> };
    expect(Object.values(file.entries).find((e) => e.kind === 'step')?.actions).toEqual([{ kind: 'click', target: { role: 'button', name: 'Save' } }]);
  });

  it('clicks the element that says exactly the name when no control answers to it', async () => {
    const { result } = await runLinks('/text-only', 'Click "Help"', 'shows "Opened"');
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
  });

  it('fills the field whose whole label is the name', async () => {
    const { result } = await runLinks('/labels', 'Fill Name with Jane', 'shows "typed here"');
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed' }] });
  });

  it.each([
    ['two whole names are the same', '/two', 'Click "api"', '"api" matches 2 visible elements (link "api", link "api")'],
    ['two names only hold the word', '/partial', 'Click "api"', '"api" matches 2 visible elements (link "Building APIs…", link "API keys")'],
    ['two buttons hold the word that a heading says exactly', '/save-two', 'Click "Save"', '"Save" matches 2 visible elements (button "Save changes", button "Save draft")'],
    ['no element has the name', '/partial', 'Click "zebra"', 'no visible element is named "zebra"'],
    ['the sentence is no step form', '/partial', 'Frobnicate the widget', 'this sentence is not one of the step forms'],
    ['two fields hold the name, leaving out what is typed in them', '/fields', 'Fill Notes with x', '"Notes" matches 2 visible elements (field "Notes A", field "Notes B")'],
  ])('skips the step and says why when %s', async (_what, url, step, reason) => {
    const { result } = await runLinks(url, step);
    expect(result.status).toBe('skipped-no-model');
    expect(result.steps).toEqual([{ index: 0, text: step, status: 'skipped-no-model', reason }]);
  });

  it('masks a token in the name of an element that a reason names', async () => {
    const { result } = await runLinks('/token', 'Click "Copy"');
    const reason = result.steps[0]?.reason ?? '';
    expect(reason).toContain('"Copy" matches 2 visible elements (button "Copy ghp_…REDACTED", button "Copy link")');
    expect(reason).not.toContain(TOKEN.slice(4));
  });
});
