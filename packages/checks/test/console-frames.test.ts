/**
 * What an embedded frame of another site writes to the console, and the browser's message that a frame of another site was
 * refused with a 403 or 429, are advisory and say why (D454). Everything else gates, whatever came first.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { MAX_FOLDED_TEXTS, type CheckContext, type RawFinding } from '@smokejumper/core';
import { consoleCheck } from '../src/console';

const APP = 'http://app.test';
const EMBED = 'https://embed.example';
const FRAME = `${EMBED}/widget`;
const ERROR = 'widget slot failed: no fill';
const REFUSAL = `Refused to display '${EMBED}/' in a frame because it set 'X-Frame-Options' to 'sameorigin'.`;
const FRAMED = `(not gating: written by an embedded frame of ${EMBED}, another site, not by this page)`;

interface Act {
  /** A frame that is not the main one commits `url`, a document that answered with `contentType`; null when none was seen. */
  frame(url: string, contentType?: string | null): void;
  /** The main frame commits `url`. */
  mainFrame(url: string): void;
  /** `column` and `line` are where in the file at `location` the call stands; both 0 for a message that no script wrote. */
  log(text: string, location?: string, column?: number, line?: number): void;
  throws(message: string, stack: string): void;
  answer(url: string, status: number, type?: string): void;
}

/** What a document answers when asked of itself; undefined stands for a document that is gone. */
type WrittenIn = (location: string) => Promise<{ url: string; top: boolean } | undefined>;

/**
 * `writtenIn` is what the document of a message's first argument answers when asked for its address, by the message's
 * location. With none, a message has no argument to ask.
 */
async function evaluate(act: (page: Act) => void, ctx: Partial<CheckContext> = {}, writtenIn?: WrittenIn): Promise<RawFinding[]> {
  const listeners = new Map<string, (event: unknown) => void>();
  const main = { url: () => `${APP}/` };
  const page = {
    on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener),
    mainFrame: () => main,
  } as unknown as Page;
  const check = consoleCheck.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
  await check.setup(page);
  const respond = (url: string, status: number, type: string, contentType: string) =>
    listeners.get('response')?.({ url: () => url, status: () => status, headers: () => ({ 'content-type': contentType }), request: () => ({ resourceType: () => type }) });
  act({
    frame: (url, contentType = 'text/html; charset=utf-8') => {
      if (contentType !== null) respond(url.split('#')[0]!, 200, 'document', contentType);
      listeners.get('framenavigated')?.({ url: () => url });
    },
    mainFrame: (url) => {
      main.url = () => url;
      listeners.get('framenavigated')?.(main);
    },
    log: (text, location = '', column = 0, line = 0) =>
      listeners.get('console')?.({ type: () => 'error', text: () => text, location: () => ({ url: location, lineNumber: line, columnNumber: column }), args: () => (writtenIn ? [{ evaluate: () => writtenIn(location) }] : []) }),
    throws: (message, stack) => listeners.get('pageerror')?.({ message, stack }),
    answer: (url, status, type = 'document') => respond(url, status, type, 'text/html'),
  });
  return check.evaluate();
}

/** `gating` of every text of every finding: the first one and those folded into it. */
const gating = (findings: RawFinding[]) => findings.map((f) => [f.gating, ...(f.alsoSeen ?? []).map((a) => a.gating)]);

describe('a console.error written by an embedded frame', () => {
  it('is advisory and says why, when the frame is of another origin', async () => {
    const [finding] = await evaluate((p) => {
      p.frame(FRAME);
      p.log(ERROR, FRAME);
    });
    expect(finding).toMatchObject({ severity: 'medium', gating: false, message: `console.error: ${ERROR} ${FRAMED}` });
  });

  it('is judged when the run evaluates, so a frame that is known only later still counts', async () => {
    const findings = await evaluate((p) => {
      p.log(ERROR, FRAME);
      p.frame(FRAME);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  it('is found when the location has a fragment that the frame\'s address does not', async () => {
    const findings = await evaluate((p) => {
      p.frame(FRAME);
      p.log(ERROR, `${FRAME}#section`);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  const onThePage: WrittenIn = async () => ({ url: `${APP}/`, top: true });

  it.each<[string, string, string, Partial<CheckContext>, WrittenIn?]>([
    ['is written by a script of another origin on the main page, such as the app\'s bundle on a CDN', FRAME, 'https://cdn.app.example/bundle.js', {}, onThePage],
    ['comes from a frame of the page\'s own origin', `${APP}/inner`, `${APP}/inner`, {}],
    ['comes from a frame of an origin of apiOrigins', FRAME, FRAME, { apiOrigins: [EMBED] }],
    ['comes from a srcdoc frame', 'about:srcdoc', 'about:srcdoc', {}],
    ['names no location', FRAME, '', {}],
  ])('still gates, with the message of before, when it %s', async (_name, frame, location, ctx, writtenIn) => {
    const [finding] = await evaluate(
      (p) => {
        p.frame(frame);
        p.log(ERROR, location);
      },
      ctx,
      writtenIn,
    );
    expect(finding).toMatchObject({ gating: true, message: `console.error: ${ERROR}` });
  });

  it('is advisory and says why, when a script inside a frame writes it and no document can be asked', async () => {
    const [finding] = await evaluate((p) => {
      p.frame(FRAME);
      p.log(ERROR, `${EMBED}/inner.js`);
    });
    expect(finding).toMatchObject({
      gating: false,
      message: `console.error: ${ERROR} (not gating: written at an address of ${EMBED}, another site, on a page with a frame of another site or a blank one; which document wrote it could not be told)`,
    });
  });

  // a frame can open the address of a script: what that script logs on the page is still the page's
  it.each<[string, string | null]>([
    ['a script', 'text/javascript'],
    ['JSON', 'application/json'],
    ['a document that no answer was seen for', null],
  ])('still gates when the frame at that address holds %s', async (_name, contentType) => {
    const script = `${EMBED}/app.js`;
    const findings = await evaluate(
      (p) => {
        p.frame(script, contentType);
        p.log(ERROR, script);
      },
      {},
      onThePage,
    );
    expect(gating(findings)).toEqual([[true]]);
  });

  it.each(['text/html', 'TEXT/HTML; charset=UTF-8', 'application/xhtml+xml'])('is advisory when the frame answered as %s', async (contentType) => {
    const findings = await evaluate((p) => {
      p.frame(FRAME, contentType);
      p.log(ERROR, FRAME);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  it('still gates when it is on another origin that only the main frame went to', async () => {
    const findings = await evaluate((p) => {
      p.mainFrame(FRAME);
      p.log(ERROR, FRAME);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  it.each([
    ['the frame first', [FRAME, `${APP}/page`]],
    ['the page first', [`${APP}/page`, FRAME]],
  ])('keeps gating when the page writes the same text too, with %s', async (_name, locations) => {
    const [finding] = await evaluate((p) => {
      p.frame(FRAME);
      for (const location of locations) p.log(ERROR, location);
    });
    expect(finding).toMatchObject({ gating: true, message: `console.error: ${ERROR}`, details: { count: 2 } });
  });

  it.each([
    ['the frame\'s text first', ['Failed for item 1', 'Failed for item 2']],
    ['the page\'s text first', ['Failed for item 2', 'Failed for item 1']],
  ])('gates a finding that folds a frame\'s text and the page\'s, with %s', async (_name, texts) => {
    const [finding] = await evaluate((p) => {
      p.frame(FRAME);
      for (const text of texts) p.log(text, text === 'Failed for item 1' ? FRAME : `${APP}/page`);
    });
    const all = [finding!, ...(finding!.alsoSeen ?? [])].map((f) => [f.message, f.gating]).sort();
    expect(all).toEqual([
      [`console.error: Failed for item 1 ${FRAMED}`, false],
      ['console.error: Failed for item 2', true],
    ]);
  });

  // one text is told apart by at most ten places
  const places = Array.from({ length: 10 }, (_, i) => `${EMBED}/widget/${i}`);

  it('stays advisory when ten frames write one text and one of them writes it again', async () => {
    const findings = await evaluate((p) => {
      for (const place of places) p.frame(place);
      for (const place of [...places, places[0]!]) p.log(ERROR, place);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  it('gates when one text comes from more places than are told apart', async () => {
    const eleven = [...places, `${EMBED}/widget/10`];
    const findings = await evaluate((p) => {
      for (const place of eleven) p.frame(place);
      for (const place of eleven) p.log(ERROR, place);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  // digits are folded out of a target, so these texts are one finding, and only so many of them are kept
  const many = Array.from({ length: MAX_FOLDED_TEXTS }, (_, i) => `Failed for item ${i}`);
  const own = `Failed for item ${MAX_FOLDED_TEXTS}`;
  const gatesAtAll = (findings: RawFinding[]) => gating(findings).map((texts) => texts.includes(true));

  it.each([
    ['the page\'s one last', [...many, own]],
    ['the page\'s one first', [own, ...many]],
  ])('gates when more of a frame\'s texts than are kept come with one of the page\'s, %s', async (_name, texts) => {
    const findings = await evaluate((p) => {
      p.frame(FRAME);
      for (const text of texts) p.log(text, text === own ? `${APP}/page` : FRAME);
    });
    expect(gatesAtAll(findings)).toEqual([true]);
    expect(findings[0]?.alsoSeen).toHaveLength(MAX_FOLDED_TEXTS - 1);
    expect(findings[0]?.details).toMatchObject({ moreTexts: true });
  });

  it('gates when the one text past the list is on another origin that turns out to be no frame', async () => {
    const findings = await evaluate(
      (p) => {
        p.frame(FRAME);
        for (const text of many) p.log(text, FRAME);
        p.log(own, 'https://cdn.app.example/bundle.js');
      },
      {},
      // the frame's documents are gone; the bundle's text is in the page's own
      async (location) => (location === FRAME ? undefined : { url: `${APP}/`, top: true }),
    );
    expect(gatesAtAll(findings)).toEqual([true]);
  });

  it('stays advisory when more of a frame\'s texts than are kept are all the frame\'s', async () => {
    const findings = await evaluate((p) => {
      p.frame(FRAME);
      for (const text of [...many, own]) p.log(text, FRAME);
    });
    expect(gatesAtAll(findings)).toEqual([false]);
  });
});

describe('the browser\'s message that a frame was refused', () => {
  const BLANK = 'chrome-error://chromewebdata/';

  it.each([403, 429])('is advisory and says why, when a document of that origin answered %i after it', async (status) => {
    const [finding] = await evaluate((p) => {
      p.log(REFUSAL, BLANK);
      p.answer(`${EMBED}/widget?id=1`, status);
    });
    expect(finding).toMatchObject({ gating: false });
    expect(finding?.message).toBe(
      `console.error: ${REFUSAL} (not gating: ${EMBED} answered ${status} to this browser and may refuse automated browsers; open the page yourself to check)`,
    );
  });

  it.each<[string, (p: Act) => void]>([
    ['no document answered', () => {}],
    ['the document answered 200', (p) => p.answer(FRAME, 200)],
    ['the document answered 404', (p) => p.answer(FRAME, 404)],
    ['only a script of that origin answered 403', (p) => p.answer(`${EMBED}/a.js`, 403, 'script')],
    ['a document of another origin answered 403', (p) => p.answer('https://other.example/', 403)],
  ])('still gates, with the message of before, when %s', async (_name, answer) => {
    const [finding] = await evaluate((p) => {
      answer(p);
      p.log(REFUSAL, BLANK);
    });
    expect(finding).toMatchObject({ gating: true, message: `console.error: ${REFUSAL}` });
  });

  it.each([
    ['the page\'s own origin', `${APP}/`, {}],
    ['an origin of apiOrigins', `${EMBED}/`, { apiOrigins: [EMBED] }],
  ])('still gates for %s, even with a 403', async (_name, framed, ctx: Partial<CheckContext>) => {
    const findings = await evaluate((p) => {
      p.answer(framed, 403);
      p.log(`Refused to display '${framed}' in a frame because it set 'X-Frame-Options' to 'deny'.`, BLANK);
    }, ctx);
    expect(gating(findings)).toEqual([[true]]);
  });

  // Chromium names only the origin, so which frame a message is about cannot be told: every document of it must have refused
  it.each([200, 204, 304, 404, 500])('still gates when another document of the origin answered %i, before or after the 403', async (other) => {
    for (const order of [[403, other], [other, 403]]) {
      const findings = await evaluate((p) => {
        order.forEach((status, i) => p.answer(`${EMBED}/doc/${i}`, status));
        p.log(REFUSAL, BLANK);
      });
      expect(gating(findings)).toEqual([[true]]);
    }
  });

  it('still gates when the document that answered 200 comes after the message', async () => {
    const findings = await evaluate((p) => {
      p.answer(`${EMBED}/a`, 403);
      p.log(REFUSAL, BLANK);
      p.answer(`${EMBED}/b`, 200);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  it('is advisory when every document of the origin refused, and names the lowest status', async () => {
    const [finding] = await evaluate((p) => {
      p.answer(`${EMBED}/a`, 429);
      p.answer(`${EMBED}/b`, 403);
      p.log(REFUSAL, BLANK);
    });
    expect(finding).toMatchObject({ gating: false, message: expect.stringContaining(`${EMBED} answered 403 `) });
  });

  it.each<[string, (p: Act) => void]>([
    ['a redirect to the refusal, which no frame shows', (p) => p.answer(`${EMBED}/go`, 302)],
    ['a script of the origin that answered 200', (p) => p.answer(`${EMBED}/a.js`, 200, 'script')],
    ['a document of another origin that answered 200', (p) => p.answer('https://other.example/', 200)],
  ])('stays advisory beside %s', async (_name, answer) => {
    const findings = await evaluate((p) => {
      answer(p);
      p.answer(`${EMBED}/blocked`, 403);
      p.log(REFUSAL, BLANK);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  // the browser never writes more than the origin, so words that do are not its sentence
  it('still gates a message that names more than the origin, even when every document refused', async () => {
    const findings = await evaluate((p) => {
      p.answer(FRAME, 403);
      p.log(`Refused to display '${FRAME}' in a frame because it set 'X-Frame-Options' to 'sameorigin'.`, BLANK);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  // an app may log a text that it caught: those words are then the app's, whatever they say
  it.each<[string, string, string, number, Partial<CheckContext>]>([
    ['words follow the sentence', `${REFUSAL} checkout failed`, BLANK, 0, {}],
    ['the sentence does not end', REFUSAL.slice(0, -1), BLANK, 0, {}],
    ['another line follows', `${REFUSAL}\ncheckout failed`, BLANK, 0, {}],
    ['a script of the page wrote it', REFUSAL, `${APP}/app.js`, 17, {}],
    ['a script of an origin of apiOrigins wrote it', REFUSAL, 'https://cdn.app.example/app.js', 17, { apiOrigins: ['https://cdn.app.example'] }],
  ])('still gates, even with a 403, when %s', async (_name, text, location, column, ctx) => {
    const findings = await evaluate((p) => {
      p.answer(`${EMBED}/`, 403);
      p.log(text, location, column);
    }, ctx);
    expect(gating(findings)).toEqual([[true]]);
  });

  // a script stands at a line or a column whatever its address is: an eval source map of a dev server, a file of another origin, none
  it.each<[string, string, number, number]>([
    ['an eval source map of a dev server', 'webpack-internal:///./src/a.js', 5, 3],
    ['a script with no address', '', 5, 3],
    ['a script of another origin', 'https://cdn.app.example/a.js', 5, 3],
    ['a script of another origin, on its first line', 'https://cdn.app.example/a.js', 17, 0],
    ['a script of the page, at the start of a line', `${APP}/app.js`, 0, 3],
  ])('still gates, even with a 403, when the sentence was written by %s', async (_name, location, column, line) => {
    const findings = await evaluate((p) => {
      p.answer(`${EMBED}/`, 403);
      p.log(REFUSAL, location, column, line);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  it.each([
    ['no address', ''],
    ['the address of the page, with no line or column', `${APP}/`],
    ['the address of the error page of the frame', BLANK],
  ])('is advisory when the browser\'s message comes with %s', async (_name, location) => {
    const findings = await evaluate((p) => {
      p.answer(`${EMBED}/`, 403);
      p.log(REFUSAL, location);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  it('is told apart by its origin from another refusal that has no proof', async () => {
    const findings = await evaluate((p) => {
      p.answer(FRAME, 403);
      p.log(REFUSAL, BLANK);
      p.log("Refused to display 'https://other.example/' in a frame because it set 'X-Frame-Options' to 'sameorigin'.", BLANK);
    });
    expect(findings.map((f) => [f.message.includes('embed.example'), f.gating])).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});

// a page may navigate a frame without end, so only so much is kept; past that, nothing is lowered by it
describe('the addresses of frames and the origins of documents that are kept', () => {
  const KEPT = 200;
  const addresses = (n: number) => Array.from({ length: n }, (_, i) => `${EMBED}/widget/${i}`);

  it.each([
    ['stays advisory', KEPT, false],
    ['gates', KEPT + 1, true],
  ])('%s when frames held %i addresses', async (_name, count, gates) => {
    const findings = await evaluate((p) => {
      for (const address of addresses(count)) p.frame(address);
      p.log(ERROR, `${EMBED}/widget/0`);
    });
    expect(gating(findings)).toEqual([[gates]]);
  });

  it.each([
    ['stays advisory', KEPT, false],
    ['gates', KEPT + 1, true],
  ])('%s when documents of %i origins answered', async (_name, count, gates) => {
    const findings = await evaluate((p) => {
      p.answer(`${EMBED}/a`, 403);
      for (let i = 1; i < count; i++) p.answer(`https://site${i}.example/`, 403);
      p.log(REFUSAL, 'chrome-error://chromewebdata/');
    });
    expect(gating(findings)).toEqual([[gates]]);
  });

  it('counts an address once, however often a frame goes to it', async () => {
    const findings = await evaluate((p) => {
      for (let i = 0; i <= KEPT; i++) p.frame(FRAME);
      p.log(ERROR, FRAME);
    });
    expect(gating(findings)).toEqual([[false]]);
  });
});

// a script of another site may write without end, and each question of where is a read of the page
describe('the documents asked where a message was written', () => {
  const ASKED = 200;

  const script = `${EMBED}/widget.js`;
  /** What is found after `act`, when every document asked says it is a frame of the other site: the reads and the findings. */
  async function asking(act: (p: Act) => void): Promise<[number, RawFinding[]]> {
    let reads = 0;
    const findings = await evaluate(act, {}, async () => {
      reads++;
      return { url: FRAME, top: false };
    });
    return [reads, findings];
  }
  const times = (p: Act, count: number, location = script) => {
    for (let i = 0; i < count; i++) p.log(ERROR, location, 1, 1);
  };

  it('asks for the first 200 messages and records each one after those as not gating, saying why', async () => {
    const [reads, findings] = await asking((p) => times(p, ASKED + 3));
    expect([reads, findings.map((f) => [f.gating, f.details?.['count'], f.message])]).toEqual([
      ASKED,
      [[false, 3, `console.error: ${ERROR} (not gating: written at an address of ${EMBED}, another site; only the first 200 such messages of a page are asked which frame wrote them)`]],
    ]);
  });

  it('gates the same text that the page writes as well', async () => {
    const [, findings] = await asking((p) => {
      times(p, ASKED + 3);
      p.log(ERROR, `${APP}/app.js`, 1, 1);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  // past the messages that are asked, a proof says only that nothing was looked at: however many there are, none is the app's
  const sites = (count: number) => Array.from({ length: count }, (_, i) => `https://site${i}.example/ad.js`);

  it('stays advisory when past those one text comes at addresses of more sites than are told apart', async () => {
    const [, findings] = await asking((p) => {
      times(p, ASKED);
      for (const site of sites(11)) p.log('no fill', site, 1, 1);
    });
    expect(gating(findings)).toEqual([[false]]);
  });

  it('gates that text when the page writes it too', async () => {
    const [, findings] = await asking((p) => {
      times(p, ASKED);
      for (const site of sites(11)) p.log('no fill', site, 1, 1);
      p.log('no fill', `${APP}/app.js`, 1, 1);
    });
    expect(gating(findings)).toEqual([[true]]);
  });

  it('stays advisory when the texts past the list come at addresses of more sites than are kept', async () => {
    const [, findings] = await asking((p) => {
      times(p, ASKED);
      for (let i = 0; i < MAX_FOLDED_TEXTS; i++) p.log(`no fill ${i}`, script, 1, 1);
      sites(MAX_FOLDED_TEXTS + 1).forEach((site, i) => p.log(`no fill ${MAX_FOLDED_TEXTS + i}`, site, 1, 1));
    });
    expect(gating(findings).map((texts) => texts.includes(true))).toEqual([false]);
  });

  it('counts no message at an address of the page\'s own', async () => {
    const [reads, findings] = await asking((p) => {
      times(p, ASKED + 3, `${APP}/app.js`);
      times(p, 1);
    });
    expect([reads, findings.map((f) => [f.gating, f.details?.['count']])]).toEqual([1, [[true, ASKED + 3]]]);
  });
});

describe('an uncaught exception', () => {
  const stack = (origin: string) => `Error\n    at f (${origin}/a.js:1:2)`;
  const many = Array.from({ length: MAX_FOLDED_TEXTS }, (_, i) => `boom ${i}`);

  it('still gates when the app\'s own comes after more of another origin\'s than are kept', async () => {
    const [finding] = await evaluate((p) => {
      for (const text of many) p.throws(text, stack(EMBED));
      p.throws(`boom ${MAX_FOLDED_TEXTS}`, stack(APP));
    });
    const all = [finding!, ...(finding!.alsoSeen ?? [])];
    expect(all).toHaveLength(MAX_FOLDED_TEXTS);
    expect(all.filter((f) => f.gating).map((f) => [f.severity, f.message])).toEqual([['high', `Uncaught exception: boom ${MAX_FOLDED_TEXTS}`]]);
  });
});

describe('what the browser prints when it refuses a permission', () => {
  const STORAGE = 'requestStorageAccess: Permission denied.';
  const CAMERA = 'Permissions policy violation: camera is not allowed in this document.';

  it.each([
    ['the storage access of a frame', STORAGE, FRAME],
    ['the storage access, at an address of the page', STORAGE, `${APP}/`],
    ['the storage access, asked for another site', 'requestStorageAccessFor: Permission denied.', `${APP}/`],
    ['a storage access with no gesture', 'requestStorageAccess: Must be handling a user gesture to use.', FRAME],
    ['a permission of another site', CAMERA, FRAME],
    ['a permission of another site, as a violation', `[Violation] ${CAMERA}`, FRAME],
  ])('is no finding for %s', async (_name, text, location) => {
    expect(await evaluate((p) => p.log(text, location))).toEqual([]);
  });

  it.each([
    ['a permission of the page itself', CAMERA, `${APP}/app.js`],
    ['a longer text of an app', `${STORAGE} Sign-in is not possible`, `${APP}/app.js`],
    ['another failure of the same call', 'requestStorageAccess: The document is sandboxed.', `${APP}/app.js`],
  ])('is still reported for %s', async (_name, text, location) => {
    expect(gating(await evaluate((p) => p.log(text, location)))).toEqual([[true]]);
  });
});
