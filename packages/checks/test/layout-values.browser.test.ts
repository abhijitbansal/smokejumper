/**
 * What the `layout` check says of a covered thing reaches the report, so it holds nothing a visitor typed or a server filled
 * in, and a long text is masked before it is cut. The check also survives a page that answers it with anything (D434).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
import { layout } from '../src/index';
import { createEnv, type Env } from './helpers';

/** `content` under a fixed bar at the foot of a page too short to scroll it clear. */
const under = (content: string, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{margin:0;font:16px/1.5 sans-serif}.space{height:680px}main>*:not(.space){display:block;margin:0 0 0 20px;width:200px;height:40px}.bar{position:fixed;left:0;right:0;bottom:0;height:160px;background:#222}</style></head><body><main><div class="space"></div>${content}</main><div class="bar"></div>${script}</body></html>`;

const URL_WITH_PASSWORD = 'https://ci:S3cret-Passw0rd-that-is-long-1234@preview.example.test/';

const PAGES: Record<string, string> = {
  password: '<input type="password" value="hunter2-Correct-Horse">',
  text: '<input type="text" value="jane@corp.example">',
  textarea: '<textarea>the private note</textarea>',
  editable: '<div contenteditable="true">the private draft</div>',
  'label-around-textarea': '<label>Notes <textarea>the private note</textarea></label>',
  submit: '<input type="submit" value="Send order">',
  button: '<input type="button" value="Show more">',
  reset: '<input type="reset" value="Start again">',
  url: `<a href="/x">${URL_WITH_PASSWORD}</a>`,
};

describe('layout check: what it says of a covered thing', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: Object.fromEntries(Object.entries(PAGES).map(([name, content]) => [`/values/${name}.html`, respond.html(under(content))])) });
  });
  afterAll(() => env.close());

  const covered = async (name: string) => {
    const r = await env.run({ path: `/values/${name}.html`, width: 375, checks: [layout] });
    expect(r.warnings).toEqual([]);
    return r.findings.map((f) => ({ covered: f.details?.['covered'], message: f.message }));
  };

  it.each([
    ['password', '<input>'],
    ['text', '<input>'],
    ['textarea', '<textarea>'],
    ['editable', '<div>'],
    ['label-around-textarea', 'Notes'],
  ])('names the covered %s field by %s and not by what it holds', async (name, said) => {
    const [first] = await covered(name);
    expect((first!.covered as string[])[0]).toBe(said);
    expect(JSON.stringify(first)).not.toMatch(/hunter2|jane@corp|private/);
  });

  it.each([
    ['submit', 'Send order'],
    ['button', 'Show more'],
    ['reset', 'Start again'],
  ])('names an input of type %s by its value', async (name, said) => {
    expect((await covered(name)).map((f) => f.covered)).toEqual([[said]]);
  });

  it('masks a text before it cuts it, so the password in an address is never half shown', async () => {
    const [first] = await covered('url');
    expect(first!.covered).toEqual(['https://REDACTED@preview.example.test/']);
    expect(first!.message).not.toContain('S3cret');
  });
});
