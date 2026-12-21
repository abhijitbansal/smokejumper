import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding, RunEvent } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOG_KEEP } from '../src/log/dir';
import { LOG_HEAD, MAX_LOG_ITEMS, MAX_LOG_TEXT, fromRunEvent, findingEvents, logLine, type LogEvent } from '../src/log/events';
import { MAX_HELD_EVENTS } from '../src/log/run-log';
import { richReport } from './report-fixture';
import { RUN_ID, NOW, HOUR, START, warning, harness, privateDir, linesOf, FINDING, SAMPLES } from './run-log-shared';

describe('logLine', () => {
  const PASSWORD = 'hunter2-s3cret-pass';
  const TOKEN = 'abcDEF0123456789tokenvalue';

  it('is one line: the head, an ISO time, then the event, ending in a newline', () => {
    const line = logLine(warning('hello'), Date.parse('2026-12-19T22:15:00.123Z'));
    expect(line).toBe(`${LOG_HEAD}"t":"2026-12-19T22:15:00.123Z","event":"warning","text":"hello"}\n`);
  });

  it('keeps a newline in a text inside the one line', () => {
    const line = logLine(warning('a\nb'), 0);
    expect(line.split('\n')).toHaveLength(2);
    expect(JSON.parse(line)).toMatchObject({ text: 'a\nb' });
  });

  it('redacts and caps every string of a line', () => {
    const line = logLine({ event: 'warning', text: `saw http://u:${PASSWORD}@h/a?token=${TOKEN} ${'x'.repeat(2000)}` }, 0);
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(TOKEN);
    expect(line).toContain('http://REDACTED@h/a?token=REDACTED');
    expect(JSON.parse(line).text.length).toBeLessThan(600);
    expect(JSON.parse(line).text.length).toBeGreaterThan(MAX_LOG_TEXT - 100);
  });

  it('redacts a string inside a nested object and an array, not only the top level', () => {
    const line = logLine({ ...START, flags: [`--base=http://u:${PASSWORD}@h/`], os: { platform: 'linux', release: `r?token=${TOKEN}`, arch: 'x64' } }, 0);
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(TOKEN);
    expect(line).toContain('--base=http://REDACTED@h/');
  });

  it('removes a known secret by its value, where no shape gives it away', () => {
    const CANARY = 'tok-5f1c9e-canary';
    const event = { event: 'error', text: `the server answered 403 to header x-preview: ${CANARY}` } as const;
    expect(logLine(event, 0)).toContain(CANARY);
    expect(logLine(event, 0, [CANARY])).toContain('x-preview: REDACTED');
    expect(logLine(event, 0, [CANARY])).not.toContain(CANARY);
    expect(logLine(event, 0, ['403'])).toContain('403');
  });

  it('removes the longest known secret first, so a secret that holds another is removed whole', () => {
    const SHORT = 'secret-ab';
    const LONG = 'secret-ab-and-more';
    const line = logLine(warning(`sent ${LONG} then ${SHORT}`), 0, [SHORT, LONG]);
    expect(JSON.parse(line).text).toBe('sent REDACTED then REDACTED');
  });

  it('treats a known secret as a literal, not a pattern', () => {
    const line = logLine(warning('a.b+c(d) and axb+c(d)'), 0, ['a.b+c(d)']);
    expect(JSON.parse(line).text).toBe('REDACTED and axb+c(d)');
  });

  it('a secret of exactly MIN_SECRET_LENGTH characters is removed, one of seven is not', () => {
    expect(JSON.parse(logLine(warning('x abcdefgh y abcdefg'), 0, ['abcdefgh', 'abcdefg'])).text).toBe('x REDACTED y abcdefg');
  });

  it('removes a secret held by a nested string', () => {
    const line = logLine({ ...START, flags: ['--header=canary-value-123'] }, 0, ['canary-value-123']);
    expect(line).not.toContain('canary-value-123');
  });

  // what a terminal acts on: DEL and the C1 controls (U+009B is an 8-bit CSI) and the bidi embeddings, overrides and isolates (D344)
  it.each([
    ['an 8-bit CSI', 'a\u009b2Jb', 'a 2Jb'],
    ['DEL', 'a\u007fb', 'a b'],
    ['the first C1 control, as a run', 'a\u0080\u0085\u009fb', 'a b'],
    ['a bidi override', 'a\u202eb', 'ab'],
    ['a bidi embedding', 'a\u202ab\u202c', 'ab'],
    ['a bidi isolate', 'a\u2066b\u2069', 'ab'],
  ])('writes no terminal control of a text: %s', (_name, text, expected) => {
    const line = logLine(warning(text), 0);
    expect(JSON.parse(line).text).toBe(expected);
    expect(line).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  });

  it.each([
    ['U+00A0, the first character after the C1 controls', 'a\u00a0b'],
    ['U+202F, the first character after the bidi overrides', 'a\u202fb'],
    ['U+2065, the last character before the bidi isolates', 'a\u2065b'],
    ['a newline, which JSON escapes', 'a\nb'],
    ['a lone surrogate, which JSON escapes', 'a\ud800b'],
  ])('keeps %s as it is (control for the controls stripped)', (_name, text) => {
    expect(JSON.parse(logLine(warning(text), 0)).text).toBe(text);
  });

  it('writes no terminal control of any string of an event, nested ones too', () => {
    const line = logLine({ ...START, flags: ['--a\u009bb'], os: { platform: 'l\u202einux', release: 'r', arch: 'x\u007f64' }, cwd: '/w\u2066' }, 0);
    expect(line).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(JSON.parse(line)).toMatchObject({ flags: ['--a b'], os: { platform: 'linux', arch: 'x 64' }, cwd: '/w' });
  });

  it('removes a known secret that a control character split, once the control is gone', () => {
    const SECRET = 'secret-token-1234';
    const text = 'x secret-\u202etoken-1234 y';
    expect(JSON.parse(logLine(warning(text), 0)).text).toBe('x secret-token-1234 y');
    const line = logLine(warning(text), 0, [SECRET]);
    expect(JSON.parse(line).text).toBe('x REDACTED y');
    expect(line).not.toContain('token-1234');
  });

  it('keeps at most MAX_LOG_ITEMS entries of an array', () => {
    const line = JSON.parse(logLine({ ...START, flags: Array.from({ length: MAX_LOG_ITEMS + 1 }, (_, i) => `--f${i}`) }, 0)) as { flags: string[] };
    expect(line.flags).toHaveLength(MAX_LOG_ITEMS);
    const viewports = JSON.parse(logLine({ ...FINDING, viewports: Array.from({ length: MAX_LOG_ITEMS + 1 }, (_, i) => i) }, 0)) as { viewports: number[] };
    expect(viewports.viewports).toHaveLength(MAX_LOG_ITEMS);
  });
});

describe('logLine: what a line can hold is what the type allows, at run time too', () => {
  const EXTRA = { message: 'PAGE-TEXT-CANARY', header: 'COOKIE-CANARY', body: { deep: 'BODY-CANARY' } };
  /** an event wider than its type, held in a variable: the compiler lets it through, the line must not */
  const widen = (e: LogEvent, extra: Record<string, unknown>): LogEvent => ({ ...e, ...extra }) as LogEvent;
  const keysOf = (line: string): string[] => Object.keys(JSON.parse(line) as object);

  it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: a key the type does not name is not logged', (_name, sample) => {
    const plain = logLine(sample, 1000);
    const wide = logLine(widen(sample, EXTRA), 1000);
    expect(wide).toBe(plain);
    expect(wide).not.toContain('CANARY');
    expect(JSON.parse(plain)).toMatchObject(sample); // control: every named field is there, with its value
  });

  it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: a key named log, v or t cannot change the head of the line', (_name, sample) => {
    const line = logLine(widen(sample, { log: 'evil', v: 9, t: 'never' }), Date.parse('2026-12-19T22:15:00.123Z'));
    expect(line.startsWith(`${LOG_HEAD}"t":"2026-12-19T22:15:00.123Z",`)).toBe(true);
    expect(JSON.parse(line)).toMatchObject({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:00.123Z' });
  });

  it('picks the fields of the nested git, app and os objects by name', () => {
    const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
    const line = JSON.parse(logLine({ ...run, git: { ...run.git!, remoteUrl: 'GIT-CANARY' } as never }, 0)) as { git: object };
    expect(line.git).toEqual({ commit: 'abc', branch: 'main', dirty: false, changedFiles: 0 });
    const result = SAMPLES[8] as Extract<LogEvent, { event: 'result' }>;
    const withApp = JSON.parse(logLine({ ...result, app: { ...result.app!, build: 'APP-CANARY' } as never }, 0)) as { app: object };
    expect(withApp.app).toEqual({ version: '1.2.3', source: 'meta' });
    const withOs = JSON.parse(logLine({ ...START, os: { ...START.os, hostname: 'OS-CANARY' } as never }, 0)) as { os: object };
    expect(withOs.os).toEqual({ platform: 'linux', release: '6.1', arch: 'x64' });
  });

  it.each([
    ['a count of 2 is kept', 2, { notCompared: 2 }],
    ['a count of 1 is kept', 1, { notCompared: 1 }],
    ['0 is left out (the report never holds it)', 0, {}],
    ['a negative count is left out', -1, {}],
    ['a fraction is left out', 1.5, {}],
    ['a text is left out', '2', {}],
    ['NaN is left out', Number.NaN, {}],
  ] as const)('the run event keeps git.notCompared only as a positive whole number: %s', (_label, value, extra) => {
    const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
    const line = JSON.parse(logLine({ ...run, git: { ...run.git!, dirty: true, changedFiles: 1, notCompared: value as number } }, 0)) as { git: object };
    expect(line.git).toEqual({ commit: 'abc', branch: 'main', dirty: true, changedFiles: 1, ...extra });
  });

  it('leaves out an optional field that is not set, and keeps the one that is', () => {
    const base = { event: 'run', runId: RUN_ID, runRef: 'ref', runDir: '/r', mode: 'run', baseURL: 'http://localhost:3100/', git: null } as const;
    expect(keysOf(logLine(base, 0))).not.toContain('gitReason');
    expect(JSON.parse(logLine({ ...base, gitReason: 'no-git' }, 0))).toMatchObject({ git: null, gitReason: 'no-git' });
  });

  describe('a value that is not of the type its field names', () => {
    /** a stand-in for any-typed data that reached a field: an object with a header, and a key that is itself the secret */
    const HOSTILE = { headers: { cookie: 'COOKIE-CANARY' }, 'KEY-CANARY': 'VALUE-CANARY' };
    /** the event with every leaf (also inside `git`, `os`, `app` and each entry of an array) replaced by HOSTILE; its type stays */
    const hostile = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(hostile);
      if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hostile(item)]));
      return HOSTILE;
    };
    const lineOf = (sample: LogEvent): string => logLine({ ...(hostile(sample) as object), event: sample.event } as LogEvent, 1000);

    it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: an object where a string, number or boolean belongs puts none of its keys or values in the line', (_name, sample) => {
      expect(JSON.stringify(hostile(sample))).toContain('CANARY'); // control: the input does hold the canaries
      const line = lineOf(sample);
      expect(line).not.toContain('CANARY');
      expect(line).not.toContain('cookie');
      expect(JSON.parse(line)).toMatchObject({ log: 'smokejumper', v: 1, event: sample.event });
    });

    it('an object under a string field is an empty string, and a number or a boolean there is its text', () => {
      const text = (value: unknown): unknown => (JSON.parse(logLine({ event: 'warning', text: value } as LogEvent, 0)) as { text: unknown }).text;
      expect(text({ headers: { cookie: 'x' } })).toBe('');
      expect(text(['a'])).toBe('');
      expect(text(null)).toBe('');
      expect(text(undefined)).toBe('');
      expect(text(42)).toBe('42');
      expect(text(true)).toBe('true');
      expect(text('kept')).toBe('kept'); // control
    });

    it('a value that is not a finite number under a number field is 0, and an array that is not an array is empty', () => {
      const round = JSON.parse(logLine({ event: 'round', round: '7', pages: Number.NaN } as unknown as LogEvent, 0)) as { round: number; pages: number };
      expect(round).toMatchObject({ round: 0, pages: 0 });
      expect(JSON.parse(logLine({ event: 'round', round: 3, pages: 2 }, 0))).toMatchObject({ round: 3, pages: 2 }); // control
      const start = JSON.parse(logLine({ ...START, flags: { 0: 'a', length: 1 } } as unknown as LogEvent, 0)) as { flags: unknown };
      expect(start.flags).toEqual([]);
      const finding = JSON.parse(logLine({ ...FINDING, viewports: [375, 'wide', Number.POSITIVE_INFINITY, 768] } as unknown as LogEvent, 0)) as { viewports: unknown };
      expect(finding.viewports).toEqual([375, 0, 0, 768]);
    });

    it('a boolean field is true only for true, and an object that is missing where a nested one belongs gives empty fields', () => {
      const finding = JSON.parse(logLine({ ...FINDING, gating: 'yes' } as unknown as LogEvent, 0)) as { gating: unknown };
      expect(finding.gating).toBe(false);
      const start = JSON.parse(logLine({ ...START, os: undefined } as unknown as LogEvent, 0)) as { os: unknown };
      expect(start.os).toEqual({ platform: '', release: '', arch: '' });
      const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
      expect((JSON.parse(logLine({ ...run, git: undefined } as unknown as LogEvent, 0)) as { git: unknown }).git).toBeNull();
    });
  });

  it('refuses an event type it does not know', () => {
    expect(() => logLine({ event: 'metrics', cpu: 1 } as unknown as LogEvent, 0)).toThrow();
  });
});

describe('RunLog: a wider event than its type', () => {
  it('logs only the named fields, held or written at once, and ignores an event type it does not know', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    const wide = { event: 'warning' as const, text: 'held', message: 'HELD-CANARY', log: 'evil' };
    h.log.event(wide);
    h.log.event({ event: 'metrics', cpu: 1 } as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    const wideLive = { event: 'warning' as const, text: 'live', message: 'LIVE-CANARY', t: 'never' };
    h.log.event(wideLive);
    h.log.end(0);
    const text = readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('CANARY');
    expect(text).not.toContain('metrics');
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
  });
});

describe('RunLog: an event that cannot be read', () => {
  it('is dropped alone, held or written at once: the events after it are written and the log says nothing', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(null as unknown as LogEvent);
    h.log.event(warning('held'));
    h.log.event(undefined as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    h.log.event('not an event' as unknown as LogEvent);
    h.log.event(warning('live'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
    expect(h.warnings).toEqual([]);
  });

  it('is dropped alone when reading its fields throws, held or written at once', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    const unreadable = { event: 'warning', get text(): string { throw new Error('no text'); } } as unknown as LogEvent;
    h.log.event(unreadable);
    h.log.event(warning('held'));
    h.log.adopt(RUN_ID);
    h.log.event(unreadable);
    h.log.event(warning('live'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
    expect(h.warnings).toEqual([]);
  });

  it('a start that has no os, and a run that has no git, are written with empty fields, and the events after them too', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event({ ...START, os: undefined } as unknown as LogEvent);
    h.log.event({ event: 'run', runId: RUN_ID, runRef: 'r', runDir: '/r', mode: 'run', baseURL: 'http://localhost:3100/', git: undefined } as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    h.log.event(warning('after'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => l['event'])).toEqual(['start', 'run', 'warning', 'end']);
    expect(lines[0]).toMatchObject({ os: { platform: '', release: '', arch: '' } });
    expect(lines[1]).toMatchObject({ git: null });
    expect(h.warnings).toEqual([]);
  });
});

describe('RunLog: keep', () => {
  it('setKeep(0) forgets the held events and their count, so a log that is raised again holds new events and a new result', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < MAX_HELD_EVENTS + 5; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.event({ event: 'result', verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: '/old/report.html' });
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.event(warning('after'));
    h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 7, findings: 1, gating: 1, report: '/new/report.html' });
    h.log.adopt(RUN_ID);
    h.log.end(7);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => l['event'])).toEqual(['warning', 'result', 'end']);
    expect(lines[1]).toMatchObject({ verdict: 'FAIL', exitCode: 7, report: '/new/report.html' });
  });

  it('after adopt, setKeep(0) stops the log for good: a later setKeep does not open a second file', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.event(warning('late'));
    h.log.end(0);
    expect(readdirSync(dir)).toEqual([`${RUN_ID}.jsonl`]);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['start']);
    expect(h.ids.calls).toBe(0);
    expect(h.warnings).toEqual([]);
  });

  it('the empty file that setKeep(0) leaves after adopt is removed by the pruning of a later run, once it is old', async () => {
    const dir = await privateDir();
    const stopped = harness(dir);
    stopped.log.adopt('20261219-070000-aaaa');
    stopped.log.setKeep(0);
    stopped.log.end(0);
    const left = join(dir, '20261219-070000-aaaa.jsonl');
    expect(statSync(left).size).toBe(0);
    utimesSync(left, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    const later = harness(dir, { keep: 1, now: () => NOW });
    later.log.adopt(RUN_ID);
    later.log.end(0);
    expect(readdirSync(dir)).toEqual([`${RUN_ID}.jsonl`]);
  });

  it('a keep of 0 set before adopt can be raised again before adopt, and then the log is written', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(START);
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.adopt(RUN_ID);
    h.log.event(warning('after'));
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['warning', 'end']);
  });

  it('a keep of 0.5 is 0: nothing is written and no old log is removed', async () => {
    const dir = await privateDir();
    const old = join(dir, '20261219-070000-aaaa.jsonl');
    writeFileSync(old, `${LOG_HEAD}"t":"x","event":"start"}\n`);
    utimesSync(old, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    const h = harness(dir, { keep: 0.5, now: () => NOW });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual(['20261219-070000-aaaa.jsonl']);
    expect(h.warnings).toEqual([]);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('a keep of %s is the default: the log is written and the oldest are pruned beyond it', async (keep) => {
    const dir = await privateDir();
    const total = DEFAULT_LOG_KEEP + 3;
    for (let i = 0; i < total; i += 1) {
      const file = join(dir, `20261219-07${String(Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}-aaaa.jsonl`);
      writeFileSync(file, `${LOG_HEAD}"t":"x","event":"start"}\n`);
      utimesSync(file, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    }
    const h = harness(dir, { keep, now: () => NOW });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toHaveLength(DEFAULT_LOG_KEEP);
    expect(readdirSync(dir)).toContain(`${RUN_ID}.jsonl`);
  });
});

describe('RunLog secrets', () => {
  it('addSecrets covers events that were held back before it was called', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(warning('the header said canary-held-value'));
    h.log.addSecrets(['canary-held-value']);
    h.log.adopt(RUN_ID);
    h.log.event(warning('and again canary-held-value'));
    h.log.end(0);
    const text = readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('canary-held-value');
    expect(text.match(/REDACTED/g)).toHaveLength(2);
  });

  it('addSecrets covers a line written after it was called', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(warning('before canary-later-value'));
    h.log.addSecrets(['canary-later-value']);
    h.log.event(warning('after canary-later-value'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines[0]).toMatchObject({ text: 'before canary-later-value' });
    expect(lines[1]).toMatchObject({ text: 'after REDACTED' });
  });
});

describe('fromRunEvent', () => {
  it('turns durationMs into ms and drops the counters', () => {
    const passEnd: RunEvent = {
      type: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'findings', findings: 2, durationMs: 120, finished: 3, scheduled: 9,
    };
    expect(fromRunEvent(passEnd)).toEqual({
      event: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'findings', findings: 2, ms: 120,
    });
  });

  it('keeps the fields of a pass-start and a round, without the scheduled count', () => {
    expect(fromRunEvent({ type: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'flows', scheduled: 9 })).toEqual({
      event: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'flows',
    });
    expect(fromRunEvent({ type: 'round', round: 2, pages: 14 })).toEqual({ event: 'round', round: 2, pages: 14 });
  });
});

describe('findingEvents', () => {
  it('carries ids, routes and severities and no message', () => {
    const report = richReport();
    const events = findingEvents(report);
    expect(events).toHaveLength(report.findings.length);
    expect(events.map((e) => Object.keys(e))).toEqual(
      report.findings.map(() => ['event', 'id', 'source', 'severity', 'gating', 'status', 'route', 'url', 'viewports']),
    );
    expect(events[1]).toEqual({
      event: 'finding', id: 'f00000000001', source: 'overflow', severity: 'high', gating: true, status: 'new', route: '/shop/route-1', url: 'http://localhost:3100/shop/route-1', viewports: [375, 768, 1440],
    });
    expect(JSON.stringify(events)).not.toContain('Text is clipped');
    expect(JSON.stringify(events)).not.toContain('.card');
  });

  it('adds ruleId from details.ruleId when it is a string, and only then', () => {
    const base = richReport();
    const proto = base.findings[1] as Finding;
    const report = {
      ...base,
      findings: [
        { ...proto, id: 'a', details: { ruleId: 'image-alt' } },
        { ...proto, id: 'b', details: { ruleId: 42 } },
        { ...proto, id: 'c', details: { other: 'x' } },
        { ...proto, id: 'd' },
      ],
    };
    const events = findingEvents(report);
    expect(events.map((e) => (e.event === 'finding' ? e.ruleId : 'not a finding'))).toEqual(['image-alt', undefined, undefined, undefined]);
    expect(events.map((e) => Object.keys(e).includes('ruleId'))).toEqual([true, false, false, false]);
  });
});
