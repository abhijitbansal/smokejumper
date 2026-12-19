// What a reply may hold before it is kept (D300): localStorage entries and cookies of the shape and number a Chrome gives,
// or nothing is saved; and no message of more JSON values than the read can afford to parse.
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { importFromChrome, NothingSaved } from '../src/auth/chrome-attach';
import { connectCdp } from '../src/auth/cdp';
import {
  hasTooManyValues,
  KeptBytes,
  MAX_COOKIE_CHARS,
  MAX_COOKIES,
  MAX_KEPT_BYTES,
  MAX_MESSAGE_VALUES,
  MAX_STORAGE_CHARS,
  MAX_STORAGE_ENTRIES,
  writtenBytes,
} from '../src/auth/chrome-reply';
import { fakeChrome, type FakeChromeOptions, type FakeCookie } from './fake-chrome';
import { closePeers, serverFrame, startPeer } from './ws-peer';

const ORIGIN = 'https://app.example.test';
const REFUSED = 'Chrome could not be read';

const cookie = (name: string, over: Record<string, unknown> = {}): FakeCookie =>
  ({ name, value: 'v', domain: 'app.example.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax', ...over }) as FakeCookie;

async function read(options: FakeChromeOptions, origins: readonly string[] = [ORIGIN]) {
  const { connect } = fakeChrome(options);
  return importFromChrome({ connect, endpoint: 'ws://127.0.0.1:9/devtools/browser/x', origins }).then(
    (value) => ({ value, why: undefined, pending: undefined }),
    (error: NothingSaved) => ({ value: undefined, why: error.why, pending: error.pending }),
  );
}

const stored = (entries: unknown): FakeChromeOptions => ({ storage: { [ORIGIN]: entries as never } });
const jar = (cookies: unknown): FakeChromeOptions => ({ cookies: cookies as never });
const many = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));

describe('the localStorage a page shows', () => {
  it.each([
    ['not a list', { length: 1 }],
    ['a list with a number', [5]],
    ['a list with nothing', [null]],
    ['a list with a list', [['a', 'b']]],
    ['an entry with no name', [{ value: 'b' }]],
    ['an entry whose value is an object', [{ name: 'a', value: { deep: 1 } }]],
    ['an entry whose name is too long', [{ name: 'n'.repeat(MAX_STORAGE_CHARS + 1), value: 'b' }]],
    ['an entry whose value is too long', [{ name: 'a', value: 'v'.repeat(MAX_STORAGE_CHARS + 1) }]],
    ['one entry too many', many(MAX_STORAGE_ENTRIES + 1, (index) => ({ name: `k${index}`, value: '' }))],
  ])('is refused when it is %s, and nothing is saved', async (_what, entries) => {
    expect(await read(stored(entries))).toEqual({ value: undefined, why: REFUSED, pending: false });
  });

  it('is kept as names and values alone', async () => {
    const run = await read(stored([{ name: 'a', value: '1', more: { junk: true } }]));

    expect(run.value?.origins).toEqual([{ origin: ORIGIN, localStorage: [{ name: 'a', value: '1' }] }]);
  });

  it.each([
    ['the most entries', many(MAX_STORAGE_ENTRIES, (index) => ({ name: `k${index}`, value: 'v' }))],
    ['the longest name and value', [{ name: 'n'.repeat(MAX_STORAGE_CHARS), value: 'v'.repeat(MAX_STORAGE_CHARS) }]],
  ])('of %s is saved (control)', async (_what, entries) => {
    const run = await read(stored(entries));

    expect(run.value?.origins[0]?.localStorage).toHaveLength(entries.length);
  });
});

describe('the cookies Chrome gives', () => {
  it.each([
    ['not a list', { length: 0 }],
    ['nothing', null],
    ['a list with nothing', [null]],
    ['a list with a number', [7]],
    ['a cookie with no domain', [cookie('a', { domain: undefined })]],
    ['a kept cookie whose name is no text', [cookie('a', { name: 5 })]],
    ['a kept cookie whose value is an object', [cookie('a', { value: { deep: 1 } })]],
    ['a kept cookie whose value is too long', [cookie('a', { value: 'v'.repeat(MAX_COOKIE_CHARS + 1) })]],
    ['a kept cookie whose path is too long', [cookie('a', { path: '/'.repeat(MAX_COOKIE_CHARS + 1) })]],
    ['a kept cookie whose name is too long', [cookie('n'.repeat(MAX_COOKIE_CHARS + 1))]],
    ['a kept cookie whose partition site is too long', [cookie('a', { partitionKey: { topLevelSite: `${ORIGIN}/${'s'.repeat(MAX_COOKIE_CHARS)}` } })]],
    ['a kept cookie whose expiry is a text', [cookie('a', { expires: '-1' })]],
    // 1e999 in a reply parses to this, and it would be saved as null
    ['a kept cookie whose expiry is no finite number', [cookie('a', { expires: Infinity })]],
    ['a kept cookie whose httpOnly is a text', [cookie('a', { httpOnly: 'yes' })]],
    ['a kept cookie whose secure is missing', [cookie('a', { secure: undefined })]],
    ['a kept cookie with another sameSite', [cookie('a', { sameSite: 'Loose' })]],
    ['a kept cookie whose partition holds an object', [cookie('a', { partitionKey: { topLevelSite: ORIGIN, hasCrossSiteAncestor: {} } })]],
    ['one cookie too many', many(MAX_COOKIES + 1, (index) => cookie(`c${index}`, { domain: 'other.test' }))],
  ])('are refused when the reply is %s, and nothing is saved', async (_what, cookies) => {
    expect(await read(jar(cookies))).toEqual({ value: undefined, why: REFUSED, pending: false });
  });

  // the other side of the caps above (P25 tests): a lowered cap would refuse a jar Chrome can hold
  it('of the most, 20,000, are saved (control)', async () => {
    const run = await read(jar(many(20_000, (index) => cookie(`c${index}`))));

    expect(run.why).toBeUndefined();
    expect(run.value?.cookies).toHaveLength(20_000);
  });

  // a kept cookie's domain is a host of a kept origin, so it cannot come to 8,192: the other four fields can
  it.each([
    ['name', { name: 'n'.repeat(8_192) }],
    ['value', { value: 'v'.repeat(8_192) }],
    ['path', { path: `/${'p'.repeat(8_191)}` }],
    ['partition site', { partitionKey: { topLevelSite: `${ORIGIN}/${'s'.repeat(8_192 - ORIGIN.length - 1)}`, hasCrossSiteAncestor: false } }],
  ])('of 8,192 characters in the %s are saved (control)', async (_field, over) => {
    const run = await read(jar([cookie('c', over)]));

    expect(run.why).toBeUndefined();
    expect(run.value?.cookies).toHaveLength(1);
  });

  // only what is saved is checked in full: a cookie of another site is dropped whatever else it holds
  it('keeps only its own fields of a kept cookie, and drops another site of any shape', async () => {
    const run = await read(jar([cookie('mine', { priority: 'High', size: 2, session: true }), cookie('theirs', { domain: 'other.test', value: 5 })]));

    expect(run.value?.cookies).toEqual([cookie('mine')]);
  });
});

describe('a large honest profile', () => {
  it('is saved: a full jar of the longest cookies, and five origins of many and of large entries', async () => {
    const origins = many(5, (index) => `https://d${index}.example.test`);
    // the jar of a Chrome holds 3,300 cookies; one in three of them is for a kept origin here
    const cookies = many(3_300, (index) =>
      cookie(`c${index}`, { domain: index % 3 === 0 ? '.example.test' : 'other.test', value: 'v'.repeat(4_000) }),
    );
    // an entry that holds JSON, as apps keep their state
    const state = `[${'{},'.repeat(400_000)}{}]`;
    const entries = [...many(20_000, (index) => ({ name: `small-${index}`, value: 'x' })), { name: 'state', value: state }];

    const run = await read({ cookies, storage: Object.fromEntries(origins.map((origin) => [origin, entries])) }, origins);

    expect(run.why).toBeUndefined();
    expect(run.value?.cookies).toHaveLength(1_100);
    expect(run.value?.origins.map((origin) => origin.localStorage.length)).toEqual([20_001, 20_001, 20_001, 20_001, 20_001]);
  });
});

// The cap counts the bytes the state file holds (D301): each text as JSON.stringify writes it, escapes included, in UTF-8,
// and a fixed 64 for each entry or cookie. The numbers are literals, so that a changed cap or cost is seen.
describe('all that one read keeps', () => {
  const TOO_LARGE = 'the sign-in is too large to save';
  const CAP = 64_000_000;
  const ENTRY_COST = 64;
  const origins = many(3, (index) => `https://d${index}.example.test`);
  // one string that every entry refers to, so these totals cost the test no memory; with its 64 an entry costs 1,000,000
  const mega = 'v'.repeat(1_000_000 - ENTRY_COST);
  /** Entries that cost `bytes` in all (at least 64): all of 1,000,000 but the last. */
  const holding = (bytes: number): Array<{ name: string; value: string }> => {
    const lastCost = ((bytes - ENTRY_COST) % 1_000_000) + ENTRY_COST;
    return [
      ...many((bytes - lastCost) / 1_000_000, () => ({ name: '', value: mega })),
      { name: '', value: 'v'.repeat(lastCost - ENTRY_COST) },
    ];
  };
  const HALF = CAP / 2;
  const storage = (...bytes: number[]): FakeChromeOptions['storage'] =>
    Object.fromEntries(bytes.map((count, index) => [origins[index] as string, holding(count)]));
  // 64 for the cookie, name 1, domain 15, path 1 and this value: 100 bytes
  const sid = (over: Record<string, unknown> = {}): FakeCookie => cookie('c', { domain: 'd0.example.test', value: 'v'.repeat(19), ...over });

  it('is saved when two origins come to the most', async () => {
    const run = await read({ storage: storage(HALF, HALF) }, origins);

    expect(run.why).toBeUndefined();
    expect(run.value?.origins.map((origin) => origin.origin)).toEqual(origins.slice(0, 2));
  });

  // the reason alone is compared: what was read is too long to print
  it('is refused when two origins come to one byte more, with nothing saved', async () => {
    const run = await read({ storage: storage(HALF, HALF + 1) }, origins);

    expect([run.why, run.pending]).toEqual([TOO_LARGE, false]);
  });

  // the file writes a lone surrogate as `\ud800`: 6 bytes for one character, and 44 million of them were once kept (P25 N1)
  it('counts a lone surrogate as the 6 bytes that are written: 5,333,333 of them and the rest of the cap are saved', async () => {
    const lone = [{ name: '', value: '\ud800'.repeat(5_333_333) }];

    const run = await read({ storage: { [origins[0] as string]: holding(CAP - 31_999_998 - ENTRY_COST), [origins[1] as string]: lone } }, origins);

    expect(run.why).toBeUndefined();
  });

  it('is refused when the escapes of lone surrogates take it one byte past the most, though the characters are far fewer', async () => {
    const lone = [{ name: '', value: '\ud800'.repeat(5_333_333) }];

    const run = await read({ storage: { [origins[0] as string]: holding(CAP - 31_999_998 - ENTRY_COST + 1), [origins[1] as string]: lone } }, origins);

    expect([run.why, run.pending]).toEqual([TOO_LARGE, false]);
  });

  // 100,000 entries with no name and no value cost 3,200,000: the cost of an entry is its own, not only its texts (P25 N4)
  it.each([
    ['the most', 0, undefined],
    ['one byte more', 1, TOO_LARGE],
  ])('counts 100,000 empty entries as 64 bytes each: with %s', async (_what, extra, why) => {
    const empties = many(100_000, () => ({ name: '', value: '' }));

    const run = await read({ storage: { [origins[0] as string]: holding(CAP - 6_400_000 + extra), [origins[1] as string]: empties } }, origins);

    expect(run.why).toBe(why);
  });

  it.each([
    ['cookies that fill it', [sid()], undefined],
    ['a cookie one byte longer', [sid({ value: 'v'.repeat(20) })], TOO_LARGE],
    ['a cookie that fills it but for its partition site', [sid({ partitionKey: { topLevelSite: 'https://example.test' } })], TOO_LARGE],
    ['cookies of another site, which are not kept', [sid(), sid({ domain: 'other.test' })], undefined],
  ])('counts the storage and the cookies together: %s', async (_what, cookies, why) => {
    const run = await read({ storage: storage(CAP - 100), cookies }, origins);

    expect(run.why).toBe(why);
  });

  it('stops at the origin that takes it past the most: no later page, no cookie, and its tab closed', async () => {
    const { connect, log } = fakeChrome({ storage: storage(CAP, ENTRY_COST, ENTRY_COST) });

    const why = await importFromChrome({ connect, endpoint: 'ws://127.0.0.1:9/devtools/browser/x', origins }).then(
      () => undefined,
      (error: NothingSaved) => error.why,
    );

    expect(why).toBe(TOO_LARGE);
    expect(log.visited.map((url) => new URL(url).origin)).toEqual(origins.slice(0, 2));
    expect(log.sent.map((sent) => sent.method)).not.toContain('Storage.getCookies');
    expect(log.pagesClosed).toBe(1);
  });

  it('of the large profile is saved: 28,251,140 characters, as much as the profile that was measured', async () => {
    const five = many(5, (index) => `https://d${index}.example.test`);
    const cookies = many(550, (index) => cookie(`c${String(index).padStart(3, '0')}`, { domain: 'd0.example.test', value: 'v'.repeat(3_991) }));
    const entries = Object.fromEntries(five.map((origin) => [origin, [{ name: '', value: 'v'.repeat(5_209_018) }]]));

    const run = await read({ cookies, storage: entries }, five);

    expect(run.why).toBeUndefined();
  });
});

describe('the values of one message', () => {
  /** What a command gives when the peer answers it with `text`. */
  async function answered(text: string): Promise<string> {
    const peer = await startPeer({
      onFrame: (frame, { socket }) => {
        if (frame.opcode === 8) return void socket.end(serverFrame({ opcode: 8, payload: frame.payload }));
        socket.write(serverFrame({ opcode: 1, payload: Buffer.from(text) }));
      },
    });
    const connection = await connectCdp(peer.url);
    try {
      return await connection.send('Browser.getVersion').then(
        () => 'answered',
        (error: Error) => error.message,
      );
    } finally {
      await connection.close();
      await closePeers();
    }
  }

  // the reply has 4 separators of its own: `{` of the reply, `,` after the id, `{` of the result and `[` of the list
  const zeros = (separators: number): string => `{"id":1,"result":{"a":[0${',0'.repeat(separators - 4)}]}}`;

  it.each([
    // a literal, so that a lower cap is seen: the most in one message of a full cookie jar and of origins at their quota
    ['as many values as a large profile gave', zeros(60_146), 'answered'],
    ['the most values', zeros(MAX_MESSAGE_VALUES), 'answered'],
    ['one value more', zeros(MAX_MESSAGE_VALUES + 1), 'the connection is closed'],
    ['that many commas inside a text', `{"id":1,"result":{"a":"${','.repeat(MAX_MESSAGE_VALUES)}"}}`, 'answered'],
    ['escaped quotes, then that many commas inside the text', `{"id":1,"result":{"a":"\\"\\\\\\"${','.repeat(MAX_MESSAGE_VALUES)}"}}`, 'answered'],
    ['a text that ends in a backslash, then too many values', `{"id":1,"result":{"a":"\\\\","b":[0${',0'.repeat(MAX_MESSAGE_VALUES)}]}}`, 'the connection is closed'],
  ])('a reply of %s', async (_what, text, outcome) => {
    expect(await answered(text)).toBe(outcome);
  });

  it('that are too many cut the connection, for an event as for a reply, also in the bytes of the handshake', async () => {
    const event = `{"method":"x","params":[0${',0'.repeat(MAX_MESSAGE_VALUES)}]}`;
    // the event arrives with the reply to the handshake, and every command is answered
    const peer = await startPeer({
      after: serverFrame({ opcode: 1, payload: Buffer.from(event) }),
      onFrame: (_frame, { socket }) => void socket.write(serverFrame({ opcode: 1, payload: Buffer.from('{"id":1,"result":{}}') })),
    });
    const connection = await connectCdp(peer.url);

    const outcome = await connection.send('Browser.getVersion').then(
      () => 'answered',
      (error: Error) => error.message,
    );

    expect(outcome).toBe('the connection is closed');
    await (await peer.connected).gone;
    await closePeers();
  });
});

describe('the bytes a text is written as', () => {
  // what JSON.stringify writes between the quotes, in UTF-8
  it.each([
    ['nothing', '', 0],
    ['plain text', 'plain', 5],
    ['a quote', '"', 2],
    ['a backslash', '\\', 2],
    ['a newline, written as \\n', '\n', 2],
    ['a tab, written as \\t', '\t', 2],
    ['a control character with no short form, written as \\u0001', '\u0001', 6],
    ['the last control character, written as \\u001f', '\u001f', 6],
    ['DEL, which is not escaped', '\u007f', 1],
    ['a two-byte character', 'é', 2],
    ['a three-byte character', '€', 3],
    ['a line separator, which is not escaped', ' ', 3],
    ['a surrogate pair, one character outside the BMP', '😀', 4],
    ['a lone high surrogate, written as \\ud800', '\ud800', 6],
    ['a lone low surrogate, written as \\udc00', '\udc00', 6],
    ['a low surrogate before a high one, which are two lone ones', '\ude00\ud83d', 12],
    ['a high surrogate before a letter, which is lone', '\ud83da', 7],
  ])('is as many as the file holds for %s', (_what, text, bytes) => {
    expect(writtenBytes(text)).toBe(bytes);
  });

  // the oracle is the platform's own writer: nothing here re-implements the count
  const anyUnit = fc.oneof(
    fc.integer({ min: 0, max: 0xffff }),
    fc.constantFrom(0x22, 0x5c, 0x1f, 0x7f, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000),
  );
  prop.prop([fc.array(anyUnit, { maxLength: 60 }).map((units) => String.fromCharCode(...units))])(
    'is the length of the JSON of the text in UTF-8, less its two quotes, for any text',
    (text) => {
      expect(writtenBytes(text)).toBe(Buffer.byteLength(JSON.stringify(text)) - 2);
    },
  );
});

describe('the cap of what one read keeps, in bytes written', () => {
  const CAP = 64_000_000;
  const ENTRY_COST = 64;
  const COUNT = 1_000_000;

  it('is 64,000,000 bytes', () => {
    expect(MAX_KEPT_BYTES).toBe(CAP);
  });

  // an entry whose name is empty and whose value is COUNT of `char` costs 64 and COUNT times what one is written as. Each row
  // builds and counts 64 MB of text twice, about 1 s: the price of a cap of 64 million at its edge. The other kinds of
  // character are in the table and the property above; these three are a plain one, the most escaped and a pair of units.
  it.each([
    ['a plain character', 'v', 1],
    ['a lone surrogate', '\ud800', 6],
    ['a character outside the BMP', '😀', 4],
  ])('holds the most when %s fills what an earlier entry leaves, and no more', (_what, char, perChar) => {
    const filler = CAP - 2 * ENTRY_COST - perChar * COUNT;

    const atMost = new KeptBytes();
    const takenAtMost = [atMost.take('v'.repeat(filler)), atMost.take('', char.repeat(COUNT))];
    const over = new KeptBytes();
    const takenOver = [over.take('v'.repeat(filler + 1)), over.take('', char.repeat(COUNT))];

    expect({ takenAtMost, isOver: atMost.isOver }).toEqual({ takenAtMost: [true, true], isOver: false });
    expect({ takenOver, isOver: over.isOver }).toEqual({ takenOver: [true, false], isOver: true });
  });

  // 64 MB of text again, about 0.5 s
  it('charges 64 for an entry that holds no text', () => {
    const kept = new KeptBytes();
    kept.take('v'.repeat(CAP - 64));

    expect(kept.isOver).toBe(false);
    expect(kept.take('', '')).toBe(false);
  });
});

describe('the count of values before a message is parsed', () => {
  // what the count means, from a parse: the commas and opening brackets and braces outside the texts
  const separators = (value: unknown): number => {
    if (typeof value !== 'object' || value === null) return 0;
    const children = Array.isArray(value) ? value : Object.values(value);
    return 1 + Math.max(children.length - 1, 0) + children.reduce((sum: number, child) => sum + separators(child), 0);
  };
  // texts full of what the count must step over
  const nasty = fc.string({ unit: fc.constantFrom('"', '\\', ',', '[', ']', '{', '}', ':', 'a', 'é', '\n', '\u0001'), maxLength: 12 });
  const anyJson = fc.anything({ key: nasty, values: [nasty, fc.integer(), fc.boolean(), fc.constant(null)], maxDepth: 4, maxKeys: 4 });

  // `[value,0,0,...]`, padded so that a parse counts MAX_MESSAGE_VALUES + delta
  prop.prop([anyJson, fc.integer({ min: -2, max: 2 })], { numRuns: 25 })(
    'refuses a message exactly when a parse counts more than the most, for any JSON',
    (value, delta) => {
      const padding = MAX_MESSAGE_VALUES - 1 - separators(value) + delta;
      const text = `[${JSON.stringify(value)}${',0'.repeat(padding)}]`;
      const counted = separators(JSON.parse(text) as unknown);

      expect(counted).toBe(MAX_MESSAGE_VALUES + delta);
      expect(hasTooManyValues(text)).toBe(counted > MAX_MESSAGE_VALUES);
    },
  );
});
