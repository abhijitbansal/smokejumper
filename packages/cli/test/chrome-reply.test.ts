// What a reply may hold before it is kept (D300): localStorage entries and cookies of the shape and number a Chrome gives,
// or nothing is saved; and no message of more JSON values than the read can afford to parse.
import { describe, expect, it } from 'vitest';
import { importFromChrome, NothingSaved } from '../src/auth/chrome-attach';
import { connectCdp } from '../src/auth/cdp';
import {
  MAX_COOKIE_CHARS,
  MAX_COOKIES,
  MAX_KEPT_CHARS,
  MAX_MESSAGE_VALUES,
  MAX_STORAGE_CHARS,
  MAX_STORAGE_ENTRIES,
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

describe('all that one read keeps', () => {
  const TOO_LARGE = 'the sign-in is too large to save';
  const origins = many(3, (index) => `https://d${index}.example.test`);
  // one string that every entry refers to, so these totals cost the test no memory
  const mega = 'v'.repeat(1_000_000);
  /** Entries whose names and values come to `chars` characters. */
  const holding = (chars: number): Array<{ name: string; value: string }> => [
    ...many(Math.floor(chars / mega.length), () => ({ name: '', value: mega })),
    { name: '', value: mega.slice(0, chars % mega.length) },
  ];
  const HALF = MAX_KEPT_CHARS / 2;
  const storage = (...chars: number[]): FakeChromeOptions['storage'] =>
    Object.fromEntries(chars.map((count, index) => [origins[index] as string, holding(count)]));
  // name 1, domain 15, path 1 and this value: 100 characters
  const sid = (over: Record<string, unknown> = {}): FakeCookie => cookie('c', { domain: 'd0.example.test', value: 'v'.repeat(83), ...over });

  it('is saved when two origins come to the most', async () => {
    const run = await read({ storage: storage(HALF, HALF) }, origins);

    expect(run.why).toBeUndefined();
    expect(run.value?.origins.map((origin) => origin.origin)).toEqual(origins.slice(0, 2));
  });

  // the reason alone is compared: what was read is too long to print
  it('is refused when two origins come to one character more, with nothing saved', async () => {
    const run = await read({ storage: storage(HALF, HALF + 1) }, origins);

    expect([run.why, run.pending]).toEqual([TOO_LARGE, false]);
  });

  it.each([
    ['cookies that fill it', [sid()], undefined],
    ['a cookie one character longer', [sid({ value: 'v'.repeat(84) })], TOO_LARGE],
    ['a cookie that fills it but for its partition site', [sid({ partitionKey: { topLevelSite: 'https://example.test' } })], TOO_LARGE],
    ['cookies of another site, which are not kept', [sid(), sid({ domain: 'other.test' })], undefined],
  ])('counts the storage and the cookies together: %s', async (_what, cookies, why) => {
    const run = await read({ storage: storage(MAX_KEPT_CHARS - 100), cookies }, origins);

    expect(run.why).toBe(why);
  });

  it('stops at the origin that takes it past the most: no later page, no cookie, and its tab closed', async () => {
    const { connect, log } = fakeChrome({ storage: storage(MAX_KEPT_CHARS, 1, 1) });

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
