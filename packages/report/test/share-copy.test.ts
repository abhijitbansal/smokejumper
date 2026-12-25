import type { Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/html';
import { linkedFiles, listedFiles, renderShareCopy, shareElement, shareKindOf, shareRankOf, sizeText, withSendNote, type ShareParts } from '../src/html/share-copy';
import { finding, report, textOf } from './helpers';

const BOXED = 'screenshots/abc123def456-aaaaaaaa@375.png';

/** A run with one page that has a problem (/products) and one that has none (/about), and every kind of file a page can name. */
function run(): Report {
  const pass = (route: string, slug: string) => ({
    route,
    url: `http://localhost:3100${route}`,
    viewport: 375,
    kind: 'page' as const,
    status: 200,
    durationMs: 900,
    metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 },
    screenshot: `screenshots/${slug}@375.png`,
    screenshotFull: `screenshots/${slug}@375-full.png`,
    requestLog: `requests/${slug}@375.json`,
    snapshot: `snapshots/${slug}@375.yml`,
  });
  const problem = finding({
    evidence: {
      screenshot: 'screenshots/products@375.png',
      requestLog: 'requests/products@375.json',
      trace: 'traces/products@375.zip',
      pictures: [{ path: BOXED, viewport: 375, box: true }],
    },
  });
  return report([problem], { pages: [pass('/products', 'products'), pass('/about', 'about')] });
}

const parts = (over: Partial<ShareParts> = {}): ShareParts => ({ files: new Map(), gone: new Map(), listed: [], ...over });
const held = (path: string, kind: 'picture' | 'log' = 'picture') =>
  [path, { kind, element: shareElement(path, kind === 'picture' ? 'image/png' : 'application/json', 'QUJD', kind === 'log') }] as const;
/** The page without its script and style elements: what is read and what can be followed. */
const markup = (html: string): string => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, '');
/** Every `href` of a link and `src` of a picture that names a file beside the page. */
const fileAddresses = (html: string): string[] =>
  [...markup(html).matchAll(/<(?:a|img)\b[^>]*?\s(?:href|src)="([^"#:][^":]*)"/g)].map((m) => m[1] as string);

describe('shareKindOf', () => {
  it.each([
    ['screenshots/a@375.png', 'picture'],
    ['screenshots/a@375-full.jpg', 'picture'],
    ['screenshots/a.webp', 'picture'],
    ['requests/a@375.json', 'log'],
    ['snapshots/a@375.yml', 'log'],
    ['drafts/pricing.md', 'log'],
    ['drafts/pricing.yaml', 'log'],
    ['report.json', 'log'],
  ] as const)('%s may be in a copy, as a %s', (path, kind) => expect(shareKindOf(path)).toBe(kind));

  it.each([
    'traces/products@375.zip',
    'traces/a.png',
    'lighthouse/products@375.json',
    'llm.jsonl',
    'analysis/pack.json',
    'review/answer.json',
    '.auth/user.json',
    'junit.xml',
    'screenshots/a.html',
    'screenshots/a.svg',
    'screenshots/nested/a.png',
    'screenshots/../llm.jsonl',
    '/screenshots/a.png',
    'requests/a.json/',
    'requests/.json',
    'data:image/png;base64,QUJD',
    'https://example.test/a.png',
  ])('%s is never in a copy', (path) => expect(shareKindOf(path)).toBeNull());
});

describe('linkedFiles', () => {
  it('lists each file the page links to once, decoded, and no anchor or address of the web', () => {
    const page =
      '<a href="#findings">x</a><a href="https://example.test/a">y</a><a href="screenshots/a%20b@375.png"><img loading="lazy" alt="a &amp; b" src="screenshots/a%20b@375.png"></a>' +
      '<a href="requests/r&amp;d.json">log</a><a href="requests/r&amp;d.json">log again</a><script type="application/json" id="x">{"t":"<a href=\\"llm.jsonl\\">"}</script>';
    expect(linkedFiles(page)).toEqual(['screenshots/a b@375.png', 'requests/r&d.json']);
  });
});

describe('shareRankOf', () => {
  it.each([
    [BOXED, 0],
    ['report.json', 1],
    ['requests/products@375.json', 1],
    ['snapshots/products@375.yml', 1],
    ['requests/about@375.json', 3],
    ['snapshots/about@375.yml', 3],
    ['screenshots/products@375.png', 4],
    ['screenshots/about@375.png', 5],
    ['screenshots/products@375-full.png', 6],
    ['screenshots/about@375-full.png', 6],
  ])('%s is kept in place %i (0 is kept longest)', (path, rank) => expect(shareRankOf(run())(path)).toBe(rank));

  it('keeps the icon of the site longest, and no picture that only has its name', () => {
    const path = 'screenshots/site-icon.png';
    const base = run();
    expect(shareRankOf({ ...base, run: { ...base.run, site: { icon: path } } })(path)).toBe(0);
    expect(shareRankOf(base)(path)).toBe(4); // control: no report names it
  });

  it('counts a page whose only finding is ignored as a page with no problem', () => {
    const ignored = run();
    ignored.findings[0]!.status = 'suppressed';
    expect(shareRankOf(ignored)('screenshots/products@375.png')).toBe(5);
    expect(shareRankOf(ignored)('requests/products@375.json')).toBe(3);
  });

  it('gives a file with two roles the role that keeps it longest', () => {
    const both = run();
    both.findings[0]!.evidence.pictures = [{ path: 'screenshots/about@375-full.png', viewport: 375, box: true }];
    expect(shareRankOf(both)('screenshots/about@375-full.png')).toBe(0);
  });
});

describe('listedFiles', () => {
  it('names the whole result and every file of each page pass, whether the page links to it or not', () => {
    const files = (slug: string) => [
      { path: `screenshots/${slug}@375.png`, name: 'screen' },
      { path: `screenshots/${slug}@375-full.png`, name: 'whole page' },
      { path: `requests/${slug}@375.json`, name: 'requests' },
      { path: `snapshots/${slug}@375.yml`, name: 'page text' },
    ];
    expect(listedFiles(run())).toEqual([
      { label: 'The whole result', files: [{ path: 'report.json', name: 'report.json' }] },
      { label: '/products at 375 px', files: files('products') },
      { label: '/about at 375 px', files: files('about') },
    ]);
  });

  it('leaves out a pass with no file of its own', () => {
    const skipped = run();
    skipped.pages = [{ ...skipped.pages[0]!, screenshot: undefined, screenshotFull: undefined, requestLog: undefined, snapshot: undefined }];
    expect(listedFiles(skipped).map((g) => g.label)).toEqual(['The whole result']);
  });
});

describe('shareElement', () => {
  it('is an inert element that names its file and type, with the text escaped', () => {
    expect(shareElement('requests/a"<b>.json', 'application/json', 'QUJD', true)).toBe(
      '<script type="text/plain" data-sc-file="requests/a&quot;&lt;b&gt;.json" data-sc-type="application/json" data-sc-gzip>QUJD</script>',
    );
  });

  it('refuses a body that is not base64, so that no content can end the element', () => {
    expect(() => shareElement('requests/a.json', 'application/json', '</script><script>alert(1)</script>')).toThrow('not base64');
  });
});

describe('renderShareCopy', () => {
  it('leaves no address of a file beside the page, whether the file is in the copy or not', () => {
    const page = renderHtml(run());
    expect(fileAddresses(page)).toContain('screenshots/products@375.png'); // control: the light page links its files
    expect(fileAddresses(renderShareCopy(page, parts()))).toEqual([]);
    expect(fileAddresses(renderShareCopy(page, parts({ files: new Map([held(BOXED), held('requests/products@375.json', 'log')]) })))).toEqual([]);
  });

  it('turns the link of a held picture into a control of the file, and the picture waits for the script', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ files: new Map([held(BOXED)]) }));
    expect(copy).toContain(`data-sc="${BOXED}"><img loading="lazy" alt="/products at 375 px: a box round the element" data-sc-img="${BOXED}"></a>`);
  });

  it('says nothing in the place of a missing icon of the site, which is decoration', () => {
    const page = '<p>before<img class="site-icon" src="screenshots/site-icon.png" alt="" width="24" height="24">after</p>';
    expect(renderShareCopy(`<html><head></head><body>${page}</body></html>`, parts())).toContain('<p>beforeafter</p>');
  });

  it('says not in this copy at each place that has no file', () => {
    const copy = renderShareCopy(renderHtml(run()), parts());
    const text = textOf(markup(copy));
    expect(text).toContain('Picture not in this copy: /products at 375 px: a box round the element');
    expect(text).toContain('screenshot (not in this copy)');
    expect(text).toContain('trace (not in this copy)');
    expect(text).toContain('all requests (JSON file) (not in this copy)');
  });

  it('says at the top what it holds, that the screens of the app are in it, and in counts what is not', () => {
    const page = renderHtml(run());
    const copy = renderShareCopy(
      page,
      parts({
        files: new Map([held(BOXED), held('requests/products@375.json', 'log')]),
        gone: new Map([
          ['screenshots/products@375-full.png', 'size'],
          ['screenshots/about@375-full.png', 'size'],
          ['requests/about@375.json', 'size'],
          ['screenshots/about@375.png', 'absent'],
          ['traces/products@375.zip', 'never'],
          ['lighthouse/a.json', 'never'],
          ['llm.jsonl', 'never'],
        ]),
      }),
    );
    const note = textOf(/<div class="sc-note"[\s\S]*?<\/div>/.exec(copy)?.[0] ?? '');
    expect(note).toContain('This one file holds 1 picture and 1 log of the run. Whoever gets it can see the screens of the app.');
    expect(note).toContain('2 pictures and 1 log were left out to keep the file under 25 MB.');
    expect(note).toContain('1 file was not in the run folder.');
    expect(note).toContain('Never in this copy: 1 browser trace (a trace can hold a sign-in), 1 Lighthouse report, 1 other file.');
    expect(note).toContain('smokejumper report --zip');
    expect(copy.indexOf('class="sc-note"')).toBeLessThan(copy.indexOf('<nav class="tabs"'));
  });

  it('says that the pictures need the script, until the script runs', () => {
    expect(textOf(renderShareCopy(renderHtml(run()), parts()))).toContain('The pictures and logs open only with the script of this page, which is not running here.');
  });

  it('says that nothing could be added when that failed', () => {
    expect(textOf(markup(renderShareCopy(renderHtml(run()), parts({ failed: true }))))).toContain('The pictures and logs could not be added to this file.');
  });

  it('lists the files the page does not link to, each openable or not in this copy', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ files: new Map([held('report.json', 'log')]), listed: listedFiles(run()) }));
    expect(copy).toContain('<li><span>The whole result:</span> <a data-sc="report.json">report.json</a></li>');
    expect(textOf(markup(copy))).toContain('/about at 375 px: screen (not in this copy) whole page (not in this copy) requests (not in this copy) page text (not in this copy)');
  });

  it('holds each file once, however often the page uses it', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ files: new Map([held('screenshots/products@375.png')]) }));
    expect(copy.split('data-sc="screenshots/products@375.png"').length).toBeGreaterThan(2); // control: used in several places
    expect(copy.split('data-sc-file="screenshots/products@375.png"')).toHaveLength(2);
  });

  it('allows pictures from data addresses only, and no network or file address', () => {
    const page = renderHtml(run());
    const policy = (html: string) => /Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1]?.replaceAll('&#39;', "'") ?? '';
    const copy = policy(renderShareCopy(page, parts()));
    expect(copy).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-");
    expect(copy).not.toMatch(/'self'|file:|blob:|https?:|\*/);
    expect(policy(page)).toContain("img-src 'self' file: data:"); // report.html keeps its own
    // one hash more than the light page: the script that opens the files
    expect(copy.match(/'sha256-/g)?.length).toBe((policy(page).match(/'sha256-/g)?.length ?? 0) + 1);
  });

  it('gives the same bytes for the same page and files', () => {
    const page = renderHtml(run());
    expect(renderShareCopy(page, parts())).toBe(renderShareCopy(page, parts()));
  });

  // a name from a downloaded report is data: `$&`, a backtick and `$'` are patterns of a replacement string, and made the name break out of its attribute
  it.each([
    ['screenshots/a$&b.png', 'screenshots/a$&amp;b.png'],
    ['screenshots/a$`b.png', 'screenshots/a$`b.png'],
    ["screenshots/a$'b.png", 'screenshots/a$&#39;b.png'],
    ['screenshots/a$$b.png', 'screenshots/a$$b.png'],
  ])('keeps the name %s whole, in one attribute, in a held picture', (path, escaped) => {
    const page = renderHtml(report([finding({ evidence: { screenshot: path } })], { pages: [] }));
    expect(page).toContain(`<img`); // control: the page has the picture

    const copy = renderShareCopy(page, parts({ files: new Map([held(path)]) }));

    const pictures = [...copy.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(pictures.filter((tag) => tag.includes('data-sc-img='))).toEqual([`<img loading="lazy" alt="Screenshot of /products at 375 px" data-sc-img="${escaped}">`]);
    expect(pictures.filter((tag) => /\ssrc=/.test(tag))).toEqual([]);
    expect(copy).toContain(`data-sc="${escaped}"><img`);
  });

  it('keeps such a name whole in a picture that no link holds', () => {
    const path = 'screenshots/a$&b.png';
    const page = '<main><img loading="lazy" alt="x" src="screenshots/a$&amp;b.png"></main>';

    const copy = renderShareCopy(page, parts({ files: new Map([held(path)]) }));

    expect(copy).toContain('<img loading="lazy" alt="x" data-sc-img="screenshots/a$&amp;b.png">');
  });
});

describe('renderShareCopy and the command that opens a trace', () => {
  it('is left out, since the copy holds no trace and its reader has no run folder', () => {
    const page = renderHtml(report([finding()]));

    const copy = renderShareCopy(page, parts({ gone: new Map([['traces/products@375.zip', 'never']]) }));

    expect(textOf(markup(page))).toContain('npx playwright show-trace traces/products@375.zip'); // control: the page has it
    expect(textOf(markup(copy))).not.toContain('show-trace');
    expect(textOf(markup(copy))).not.toContain('From the run folder');
    expect(textOf(markup(copy))).toContain('trace (not in this copy)');
  });
});

describe('sizeText', () => {
  it.each([
    [41_400_001, 'up', '41.5 MB'],
    [25_000_000, 'down', '25 MB'],
    [25_049_999, 'down', '25 MB'],
    [25_100_000, 'up', '25.1 MB'],
    [233_456, 'up', '234 KB'],
    [233_456, 'down', '233 KB'],
    [500, 'up', '1 KB'],
    [999_999, 'up', '1 MB'],
  ] as const)('writes %i bytes, rounded %s, as %s', (bytes, round, text) => expect(sizeText(bytes, round)).toBe(text));

  it('never says a size that is smaller than the file when it rounds up, nor larger when it rounds down', () => {
    for (const bytes of [1, 999, 1000, 1001, 999_000, 999_999, 1_000_000, 1_049_999, 1_050_000, 24_999_999, 41_400_001]) {
      const value = (text: string): number => Number.parseFloat(text) * (text.endsWith('MB') ? 1_000_000 : 1000);
      expect(value(sizeText(bytes, 'up')), `${bytes} up`).toBeGreaterThanOrEqual(bytes);
      expect(value(sizeText(bytes, 'down')), `${bytes} down`).toBeLessThanOrEqual(bytes);
    }
  });
});

describe('renderShareCopy and the size it says', () => {
  const note = (copy: string): string => textOf(/<div class="sc-note"[\s\S]*?<\/div>/.exec(copy)?.[0] ?? '');
  const left = new Map<string, 'size'>([['screenshots/products@375-full.png', 'size'], ['requests/about@375.json', 'size']]);

  it('names the limit it was made with, not a fixed one', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ gone: left, limit: 5_000_000 }));
    expect(note(copy)).toContain('1 picture and 1 log were left out to keep the file under 5 MB.');
    expect(note(copy)).not.toContain('25 MB');
  });

  it('names the default limit when none is given', () => {
    expect(note(renderShareCopy(renderHtml(run()), parts({ gone: left })))).toContain('to keep the file under 25 MB.');
  });

  it('says the size the file has, and that it holds nothing, when the page alone is over the limit', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ gone: left, limit: 25_000_000, over: 41_400_001 }));
    expect(note(copy)).toContain('This one file holds no pictures or logs.');
    expect(note(copy)).toContain('The file is 41.5 MB, over the limit of 25 MB: the page alone is that large, so no pictures or logs were added.');
    expect(note(copy)).not.toContain('to keep the file under');
  });

  it('names the files that were left out because they are too large to check for secrets', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ gone: new Map([['requests/about@375.json', 'unchecked'], ['requests/products@375.json', 'unchecked']]) }));
    expect(note(copy)).toContain('2 files were left out because they are too large to check for secrets.');
    expect(note(copy)).toContain('smokejumper report --zip');
    const one = renderShareCopy(renderHtml(run()), parts({ gone: new Map([['requests/about@375.json', 'unchecked']]) }));
    expect(note(one)).toContain('1 file was left out because it is too large to check for secrets.');
  });

  it('names the files that were left out because the run holds more than the copy reads', () => {
    const copy = renderShareCopy(renderHtml(run()), parts({ gone: new Map([['requests/about@375.json', 'unread']]) }));
    expect(note(copy)).toContain('1 file was left out: the run holds more files than this copy reads.');
  });
});

describe('withSendNote', () => {
  const NAME = 'smokejumper-20261203-120000-abcd.html';
  const sendBox = (page: string): string => /<div class="send no-print" data-part="send">[\s\S]*?<\/div>/.exec(page)?.[0] ?? '';

  it('has a button near the tools that opens the file to send, with what it is, how large it is, what it holds and that it shows the screens of the app', () => {
    const page = withSendNote(renderHtml(run()), NAME, 3_212_345);
    expect(sendBox(page)).toContain(`<a class="send-open" href="${NAME}">Open the file to send</a>`);
    expect(textOf(sendBox(page))).toContain(`${NAME} is one file of 3.3 MB with the pictures and logs inside. It shows the screens of your app: look at it before you send it.`);
    expect(page.indexOf('data-part="send"')).toBeLessThan(page.indexOf('<nav class="tabs"'));
  });

  it('says the copy holds no pictures or logs when it holds none, and does not say it shows the screens', () => {
    const text = textOf(sendBox(withSendNote(renderHtml(run()), NAME, 33_300_000, false)));
    expect(text).toContain(`${NAME} is one file of 33.3 MB without pictures or logs: the note at its top says why. To send them too, run smokejumper report --zip.`);
    expect(text).not.toContain('logs inside');
    expect(text).not.toContain('shows the screens of your app');
  });

  it('does not say up to 25 MB, which a file over the limit is not', () => {
    expect(textOf(markup(withSendNote(renderHtml(run()), NAME, 41_400_001)))).not.toContain('25 MB');
  });

  it('names the file as an address and as text, whatever the name holds', () => {
    const box = sendBox(withSendNote(renderHtml(run()), 'smokejumper-a b"<c>#1?.html', 1000));
    expect(box).toContain('href="smokejumper-a%20b%22%3Cc%3E%231%3F.html"');
    expect(box).toContain('<code>smokejumper-a b&quot;&lt;c&gt;#1?.html</code>');
  });

  it('is not in a page that has no copy, nor in the copy, which says that it is the file to send', () => {
    const page = renderHtml(run());
    expect(page).not.toContain('data-part="send"');
    const copy = renderShareCopy(page, { files: new Map(), gone: new Map(), listed: [] });
    expect(copy).not.toContain('data-part="send"');
    expect(copy).toContain('<h2>This is the file to send</h2>');
  });
});
