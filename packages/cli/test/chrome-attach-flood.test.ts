// What a port that speaks enough CDP to start the read can do to it (fix pass after the D296 review, F1 and F2): make
// the read keep every id it is sent, or make it send command after command that is never answered. A loopback peer on
// node:net plays Chrome. Counts and fixed texts are the oracles; the read time limit only ends a run that should have
// been refused.
import { afterEach, describe, expect, it } from 'vitest';
import { importFromChrome, INTERRUPTED, NothingSaved, READ_TOO_SLOW } from '../src/auth/chrome-attach';
import { closePeers, serverFrame, startPeer, type ClientFrame, type Connection } from './ws-peer';

const ORIGIN = 'http://localhost:9';
/** What the read says of a peer it refuses: the text it has for any Chrome that cannot be read. */
const REFUSED = 'Chrome could not be read';
/** Ends a run that was not refused; a refused one ends on its own, long before. */
const READ_LIMIT_MS = 3_000;
/** For a run that must succeed after many round trips: a loaded CI runner took more than READ_LIMIT_MS for 1,000 of them. */
const PATIENT_READ_LIMIT_MS = 30_000;
const PATIENT_TEST_MS = 45_000;
const MIB = 1024 * 1024;

afterEach(closePeers);

interface Command {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

/** What the peer answers, by method; a method that returns undefined is never answered. */
type Script = Partial<Record<string, (command: Command, send: (message: object) => void) => object | undefined>>;

const loaded = (loaderId: unknown) => ({ method: 'Page.lifecycleEvent', sessionId: 'S', params: { name: 'load', loaderId } });
const paused = (requestId: unknown) => ({ method: 'Fetch.requestPaused', sessionId: 'S', params: { requestId } });

/** A Chrome with one origin that has one entry and no cookie; `script` replaces the answers it names. */
const chrome: Script = {
  'Target.createTarget': () => ({ targetId: 'T' }),
  'Target.attachToTarget': () => ({ sessionId: 'S' }),
  'Network.enable': () => ({}),
  'Network.setBypassServiceWorker': () => ({}),
  'Fetch.enable': () => ({}),
  'Page.enable': () => ({}),
  'Page.setLifecycleEventsEnabled': () => ({}),
  'Page.navigate': (_command, send) => {
    queueMicrotask(() => send(loaded('L1')));
    return { loaderId: 'L1' };
  },
  'Runtime.evaluate': () => ({ result: { value: { origin: ORIGIN, entries: [{ name: 'a', value: '1' }] } } }),
  'Storage.getCookies': () => ({ cookies: [] }),
  'Target.closeTarget': () => ({ success: true }),
};

async function read(script: Script = {}, readTimeoutMs = READ_LIMIT_MS) {
  const commands: Command[] = [];
  const answers = { ...chrome, ...script };
  const onFrame = (frame: ClientFrame, { socket }: Connection): void => {
    const send = (message: object): void => {
      if (!socket.destroyed) socket.write(serverFrame({ opcode: 1, payload: Buffer.from(JSON.stringify(message)) }));
    };
    if (frame.opcode === 8) return void socket.end(serverFrame({ opcode: 8, payload: frame.payload }));
    const command = JSON.parse(frame.payload.toString()) as Command;
    commands.push(command);
    const result = answers[command.method]?.(command, send);
    if (result !== undefined) send({ id: command.id, result });
  };
  const peer = await startPeer({ onFrame });
  const outcome = await importFromChrome({ endpoint: peer.url, origins: [ORIGIN], readTimeoutMs }).then(
    (value) => ({ value, why: undefined }),
    (error: NothingSaved) => ({ value: undefined, why: error.why }),
  );
  return { ...outcome, commands, count: (method: string) => commands.filter((command) => command.method === method).length };
}

describe('a peer that plays Chrome', () => {
  it('is read, when it sends no more than Chrome would (control)', async () => {
    const run = await read();

    expect(run.why).toBeUndefined();
    expect(run.value?.origins).toEqual([{ origin: ORIGIN, localStorage: [{ name: 'a', value: '1' }] }]);
  });
});

describe('the load events it keeps', () => {
  /** Page.navigate is never answered, so no id can be matched and dropped. */
  const flood = (ids: unknown[]): Script => ({
    'Page.navigate': (_command, send) => {
      for (const id of ids) send(loaded(id));
      return undefined;
    },
  });
  const ids = (count: number): string[] => Array.from({ length: count }, (_, index) => `other-load-${index}`);

  it.each([
    ['an id of 1 MiB', ['x'.repeat(MIB)]],
    ['an id of 257 characters', ['x'.repeat(257)]],
    ['an id that is no text', [{ deep: ['x'] }]],
    ['more ids than one navigation gives', ids(65)],
  ])('refuses %s', async (_what, sent) => {
    const run = await read(flood(sent));

    expect(run.why).toBe(REFUSED);
    expect(run.why).not.toBe(READ_TOO_SLOW);
  });

  it('takes an id of 256 characters that is not the one waited for (control)', async () => {
    const run = await read({
      'Page.navigate': (command, send) => {
        send(loaded('x'.repeat(256)));
        send(loaded('L1'));
        send({ id: command.id, result: { loaderId: 'L1' } });
        return undefined;
      },
    });

    expect(run.why).toBeUndefined();
    expect(run.value?.origins).toHaveLength(1);
  });

  it('takes 64 ids that are not the one waited for (control)', async () => {
    const run = await read({
      'Page.navigate': (command, send) => {
        for (const id of ids(63)) send(loaded(id));
        send(loaded('L1'));
        send({ id: command.id, result: { loaderId: 'L1' } });
        return undefined;
      },
    });

    expect(run.why).toBeUndefined();
    expect(run.value?.origins).toHaveLength(1);
  });
});

describe('the commands it is made to send', () => {
  it('stop at the most that may wait for an answer, and the read is over', async () => {
    const run = await read({
      'Network.enable': (_command, send) => {
        for (let index = 0; index < 2_000; index += 1) send(paused(`r${index}`));
        return undefined;
      },
    });

    expect(run.why).toBe(REFUSED);
    expect(run.count('Fetch.fulfillRequest')).toBeLessThanOrEqual(256);
  });

  /**
   * `count` requests paused while Network.enable is unanswered, so that `count` fulfils and that command wait together;
   * every one is answered when the last has come.
   */
  const pausedThenAnswered = (count: number, idOf: (index: number) => string = (index) => `r${index}`): Script => {
    let asked = 0;
    const fulfils: number[] = [];
    return {
      'Network.enable': (command, send) => {
        asked = command.id;
        for (let index = 0; index < count; index += 1) send(paused(idOf(index)));
        return undefined;
      },
      'Fetch.fulfillRequest': (command, send) => {
        fulfils.push(command.id);
        if (fulfils.length === count) for (const id of [...fulfils, asked]) send({ id, result: {} });
        return undefined;
      },
    };
  };

  // 255 fulfils and Network.enable are 256 commands waiting: the most; a 256th fulfil is the 257th
  it('hold the most that may wait when 255 are paused, so that 256 wait (control)', async () => {
    const run = await read(pausedThenAnswered(255));

    expect(run.why).toBeUndefined();
    expect(run.count('Fetch.fulfillRequest')).toBe(255);
  });

  it('are refused when 256 are paused, so that 257 would wait', async () => {
    const run = await read(pausedThenAnswered(256));

    expect(run.why).toBe(REFUSED);
  });

  it('are not limited when each is answered (control)', async () => {
    let asked = 0;
    const run = await read({
      'Network.enable': (command, send) => {
        send(paused('r0'));
        asked = command.id;
        return undefined;
      },
      // one at a time, 1000 in all, each answered before the next is paused
      'Fetch.fulfillRequest': (command, send) => {
        const next = Number(String(command.params.requestId).slice(1)) + 1;
        send({ id: command.id, result: {} });
        send(next < 1_000 ? paused(`r${next}`) : { id: asked, result: {} });
        return undefined;
      },
    }, PATIENT_READ_LIMIT_MS);

    expect(run.why).toBeUndefined();
    expect(run.count('Fetch.fulfillRequest')).toBe(1_000);
  }, PATIENT_TEST_MS);
});

describe('an interrupt while Chrome holds its reply, as it does while the Allow dialog is open', () => {
  it('ends the request at once, so nothing is left to keep the process alive', async () => {
    const peer = await startPeer({ reply: () => null });
    const stop = new AbortController();
    const outcome = importFromChrome({ endpoint: peer.url, origins: [ORIGIN], signal: stop.signal }).then(
      () => undefined,
      (error: NothingSaved) => ({ why: error.why, pending: error.pending }),
    );
    const connection = await peer.connected;

    stop.abort();

    expect(await outcome).toEqual({ why: INTERRUPTED, pending: true });
    // the socket ends, or the test ends at its own limit
    await connection.gone;
  });
});

describe('the ids it sends back', () => {
  const long = 'i'.repeat(MIB);
  const longest = 'i'.repeat(256);

  it.each([
    ['a target id', { 'Target.createTarget': () => ({ targetId: longest }) }, 'Target.closeTarget', 'targetId'],
    [
      'a session id',
      {
        'Target.attachToTarget': () => ({ sessionId: longest }),
        'Page.navigate': (_command: Command, send: (message: object) => void) => {
          queueMicrotask(() => send({ ...loaded('L1'), sessionId: longest }));
          return { loaderId: 'L1' };
        },
      },
      'Network.enable',
      'sessionId',
    ],
  ] as const)('takes %s of 256 characters, and sends it back (control)', async (_what, script, method, field) => {
    const run = await read(script);

    expect(run.why).toBeUndefined();
    const sent = run.commands.filter((command) => command.method === method);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((command) => (field === 'sessionId' ? command.sessionId : command.params.targetId) === longest)).toBe(true);
  });

  it('takes a request id of 256 characters, and sends it back (control)', async () => {
    const run = await read({
      'Network.enable': (_command, send) => {
        send(paused(longest));
        return {};
      },
      'Fetch.fulfillRequest': () => ({}),
    });

    expect(run.why).toBeUndefined();
    expect(run.commands.filter((command) => command.method === 'Fetch.fulfillRequest').map((command) => command.params.requestId)).toEqual([longest]);
  });

  it.each([
    ['a target id', { 'Target.createTarget': () => ({ targetId: long }) }, 'Chrome did not open a tab for the page'],
    ['a session id', { 'Target.attachToTarget': () => ({ sessionId: long }) }, REFUSED],
    [
      'a request id',
      {
        'Network.enable': (_command: Command, send: (message: object) => void) => {
          send(paused(long));
          return undefined;
        },
      },
      REFUSED,
    ],
  ] as const)('refuses %s of 1 MiB, and never sends it', async (_what, script, why) => {
    const run = await read(script);

    expect(run.why).toBe(why);
    expect(JSON.stringify(run.commands).includes(long)).toBe(false);
  });
});
