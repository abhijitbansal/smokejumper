import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CATEGORIES, LEVELS } from '../src/classify';
import { renderHtml } from '../src/index';
import { dataBlock, embedJson } from '../src/html/embed';
import { csp, SCRIPT, scriptHash } from '../src/html/script';
import { finding, pageScripts, report } from './helpers';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('base64');
const POLICY = (hash: string): string =>
  `default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;

/** The width options of the page: the values of the `<option>`s of `<select id="w">`. */
function widthOptions(html: string): string[] {
  const select = /<select id="w">([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
  return [...select.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]!);
}

/** A report whose page passes are at the given widths. */
function reportAt(widths: number[], findings = [finding()]): ReturnType<typeof report> {
  const base = report(findings);
  return { ...base, pages: widths.map((viewport) => ({ ...base.pages[0]!, viewport })) };
}

describe('the content security policy and the inline script', () => {
  it('the CSP allows exactly the script the page carries', () => {
    const html = renderHtml(report());
    const { code } = pageScripts(html);
    expect(code).toHaveLength(1);
    const hash = createHash('sha256').update(code[0]!).digest('base64');
    const content = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
    expect(content).toBe(`default-src &#39;none&#39;; img-src &#39;self&#39; file: data:; style-src &#39;unsafe-inline&#39;; script-src &#39;sha256-${hash}&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;`);
  });

  it('csp() is the policy, unescaped', () => {
    expect(csp()).toBe(POLICY(scriptHash()));
    expect(scriptHash()).toBe(sha256(SCRIPT));
    expect(scriptHash()).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });

  it('the policy comes before the style and the script, right after the charset', () => {
    const html = renderHtml(report());
    const policy = html.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(policy).toBeGreaterThan(-1);
    expect(policy).toBeLessThan(html.indexOf('<style>'));
    expect(policy).toBeLessThan(html.indexOf('<script>'));
    expect(html).toContain('<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy"');
  });

  it('the page has one executable script and it has no src', () => {
    const html = renderHtml(report());
    expect(pageScripts(html).code).toHaveLength(1);
    const tags = html.match(/<script\b[^>]*>/g) ?? [];
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag).not.toMatch(/\bsrc\s*=/i);
  });

  // the stored Day or Night is applied before the first paint, so the one script runs in the head (html-mode.test.ts); the rest of it waits for the body
  it('the script is in the head, after the style, and the page carries its text unchanged', () => {
    const html = renderHtml(report());
    expect(html).toContain(`</style>\n<script>${SCRIPT}</script>\n</head>`);
    expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('<body>'));
  });

  it('the script is the same text for any report', () => {
    const a = pageScripts(renderHtml(report()));
    const b = pageScripts(renderHtml(reportAt([375, 768, 1440], [finding({ message: 'another message', route: '/other' }), finding({ id: 'x2', fingerprint: 'x2'.padEnd(64, '1'), severity: 'low' })])));
    expect(a.code[0]).toBe(SCRIPT);
    expect(b.code[0]).toBe(a.code[0]);
  });

  it('the script parses', () => {
    expect(() => new Function(SCRIPT)).not.toThrow();
    // control: the same check fails for text that is not a program
    expect(() => new Function('function (')).toThrow();
  });

  it('the script has no sink that turns text into markup or code', () => {
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', '</script']) expect(SCRIPT).not.toContain(sink);
    expect(SCRIPT).toContain('replaceState'); // control: this is the script of the page
  });

  it('the script holds no text the HTML parser reads as the start of a comment or a script', () => {
    expect(SCRIPT).not.toContain('<!--');
    expect(SCRIPT).not.toMatch(/<script/i);
    expect(SCRIPT).toContain('replaceState'); // control: the checks above read the script of the page, not an empty text
  });

  it('the script is a constant: no report text reaches it', () => {
    const hostile = finding({ message: "'; alert(1); //", route: '/</script>', url: 'http://localhost:3100/\u2028' });
    const html = renderHtml(report([hostile]));
    expect(pageScripts(html).code).toEqual([SCRIPT]);
    expect(SCRIPT).not.toContain('alert(1)');
  });
});

describe('the hash grammar of the script', () => {
  it('knows the level and cat keys and still knows the old ones', () => {
    for (const key of ['level', 'cat', 'gate', 'sev', 'check', 'q', 'w', 'route', 'sup', 'sort', 'dir']) expect(SCRIPT).toContain(`'${key}'`);
  });

  it('knows the tag key of the Routes tab, and compares it with the tags of the controls instead of building a selector from it', () => {
    expect(/var KEYS = \[[^\]]*'tag'/.test(SCRIPT)).toBe(true);
    expect(SCRIPT).toContain("getAttribute('data-tag')");
    expect(SCRIPT).not.toMatch(/querySelector(All)?\([^)]*state\.tag/); // the address is input: it is compared with known values and never made into a selector
  });

  it('accepts exactly the levels and categories of the classifier, in its order', () => {
    const listOf = (key: string): unknown => JSON.parse(new RegExp(`${key}: (\\[[^\\]]*\\])`).exec(SCRIPT)?.[1]?.replace(/'/g, '"') ?? 'null');
    expect(listOf('level')).toEqual([...LEVELS]);
    expect(listOf('cat')).toEqual([...CATEGORIES]);
  });

  it('sorts by level by default and keeps flag as its alias', () => {
    expect(JSON.parse(/sort: (\[[^\]]*\])/.exec(SCRIPT)?.[1]?.replace(/'/g, '"') ?? 'null')).toEqual(['level', 'flag', 'route', 'width', 'check']);
  });
});

describe('embedJson and dataBlock', () => {
  it('embedJson leaves no character that can end a script element, and parses back', () => {
    const value = { a: '</script><!--', b: '\u2028\u2029&', c: ['"', "'"] };
    const text = embedJson(value);
    expect(text).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(text)).toEqual(value);
  });

  it('embedJson escapes each of the five characters by name, and only those', () => {
    expect(embedJson('<>&\u2028\u2029')).toBe('"\\u003c\\u003e\\u0026\\u2028\\u2029"');
    // control: other text, quotes and non-ASCII letters are what JSON.stringify writes
    expect(embedJson({ k: 'a"b é' })).toBe(JSON.stringify({ k: 'a"b é' }));
  });

  it('dataBlock wraps the escaped JSON', () => {
    expect(dataBlock('x', { a: '<' })).toBe('<script type="application/json" id="x">{"a":"\\u003c"}</script>');
  });

  it('a data block is not an executable script, and pageScripts reads it back by id', () => {
    const html = `<body><script>run()</script>${dataBlock('sj-a', ['</script>'])}${dataBlock('sj-b', 1)}</body>`;
    const { code, data, rest } = pageScripts(html);
    expect(code).toEqual(['run()']);
    expect(Object.keys(data)).toEqual(['sj-a', 'sj-b']);
    expect(JSON.parse(data['sj-a']!)).toEqual(['</script>']);
    expect(rest).toBe('<body></body>');
  });
});

describe('the tools of the tab bar', () => {
  it('the tools wait for the script', () => {
    const html = renderHtml(reportAt([375, 1440]));
    expect(html).toContain('<div class="tools" hidden>');
    expect(widthOptions(html)).toEqual(['', '375', '1440']);
  });

  it('the tools sit in the tab bar after the strip of the list and its arrow, with labelled controls', () => {
    const html = renderHtml(report());
    expect(html).toContain(
      '</button></div><div class="tools" hidden><label class="vh" for="q">Search findings</label><input id="q" type="search" placeholder="Search route, check, URL" autocomplete="off"><label class="vh" for="w">Width</label><select id="w"><option value="">All widths</option>',
    );
    const nav = /<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
    expect(nav).toContain('<div class="tools" hidden>');
    expect(nav.indexOf('</ul>')).toBeLessThan(nav.indexOf('<div class="tools"'));
  });

  it('the options are the distinct widths of the pages and of the findings, ascending, as px', () => {
    const base = reportAt([1440, 375, 1440], [finding({ viewports: [768, 375] }), finding({ id: 'x2', fingerprint: 'x2'.padEnd(64, '1'), viewports: [1024] })]);
    const html = renderHtml(base);
    expect(widthOptions(html)).toEqual(['', '375', '768', '1024', '1440']);
    expect(html).toContain('<option value="">All widths</option><option value="375">375 px</option><option value="768">768 px</option>');
  });

  it('a report with no width still has the All widths option and no other', () => {
    const base = report([finding({ viewports: [] })]);
    expect(widthOptions(renderHtml({ ...base, pages: [] }))).toEqual(['']);
  });
});
