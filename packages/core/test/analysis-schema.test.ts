import { describe, expect, it } from 'vitest';
import { analysisAnswerJsonSchema, ReportSchema, validateAnalysisAnswer, type Report } from '../src/index';

const GOOD = {
  route: '/pricing',
  viewport: 1440,
  kind: 'n-plus-one',
  severity: 'medium',
  confidence: 'high',
  title: 'One request per plan',
  evidence: 'GET /api/plans is called 3 times with 2 different queries (F2).',
  cause: 'The page asks for each plan on its own.',
  suggestion: 'Fetch all plans in one request.',
  cites: ['F2', 'requests/pricing@1440.json'],
};
const CTX = { routes: ['/about', '/pricing'], widths: [375, 1440], citable: ['F1', 'F2', 'analysis/stats.json', 'requests/pricing@1440.json'] };
const answer = (...anomalies: unknown[]) => ({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, anomalies });
const errorsOf = (raw: unknown, ctx = CTX): string[] => {
  const result = validateAnalysisAnswer(raw, ctx);
  if (result.ok) throw new Error('expected the answer to be refused');
  return result.errors;
};

const CITES_HINT = 'cites: use a flag id of pack.md (F1 to F2) or a file path it names, relative to the run directory';

describe('validateAnalysisAnswer', () => {
  it('accepts an anomaly that cites a flag id and a file of the pack', () => {
    expect(validateAnalysisAnswer(answer(GOOD), CTX)).toEqual({ ok: true, answer: answer(GOOD) });
  });

  it('names a cite the pack does not hold, after one hint line', () => {
    expect(validateAnalysisAnswer(answer({ ...GOOD, cites: ['F2', 'requests/zzz.json'] }), CTX)).toEqual({
      ok: false,
      errors: [CITES_HINT, 'anomalies[0].cites[1]: "requests/zzz.json" is not a flag id or a file of this pack'],
    });
  });

  it('accepts an answer with no anomalies', () => {
    expect(validateAnalysisAnswer(answer(), CTX)).toEqual({ ok: true, answer: answer() });
  });

  it('refuses a cite that climbs out of the run directory, by equality and not by resolving it', () => {
    const errors = errorsOf(answer({ ...GOOD, cites: ['../../etc/passwd'] }));
    expect(errors).toEqual([CITES_HINT, 'anomalies[0].cites[0]: "../../etc/passwd" is not a flag id or a file of this pack']);
  });

  it('says the pack has no flag ids when citable holds none, whatever the answer cites', () => {
    const errors = errorsOf(answer({ ...GOOD, cites: ['F9'] }), { ...CTX, citable: ['requests/pricing@1440.json'] });
    expect(errors).toEqual([
      'cites: this pack has no flag ids; use a file path it names, relative to the run directory',
      'anomalies[0].cites[0]: "F9" is not a flag id or a file of this pack',
    ]);
  });

  it('counts the flag ids of the pack for the hint, not the files', () => {
    const errors = errorsOf(answer({ ...GOOD, cites: ['F4'] }), { ...CTX, citable: ['F1', 'F2', 'F3', 'F10x', 'a/F5'] });
    expect(errors[0]).toBe('cites: use a flag id of pack.md (F1 to F3) or a file path it names, relative to the run directory');
  });

  it.each([
    ['no cites key', (() => { const { cites: _cites, ...rest } = GOOD; return rest; })()],
    ['an empty cites list', { ...GOOD, cites: [] }],
  ])('refuses an anomaly with %s: one line at anomalies[0].cites', (_name, anomaly) => {
    const errors = errorsOf(answer(anomaly));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^anomalies\[0\]\.cites: /);
  });

  it('lists the routes of the run before the line for a route the run does not hold', () => {
    expect(errorsOf(answer({ ...GOOD, route: '/nope' }))).toEqual(['routes of this run: /about, /pricing', 'anomalies[0].route: "/nope" is not a route of this run']);
  });

  it('refuses a viewport that is not a width of the run, and lists the widths', () => {
    expect(errorsOf(answer({ ...GOOD, viewport: 999 }))).toEqual(['anomalies[0].viewport: 999 is not a width of this run (widths: 375, 1440)']);
  });

  it('accepts an anomaly with no viewport', () => {
    const { viewport: _viewport, ...rest } = GOOD;
    expect(validateAnalysisAnswer(answer(rest), CTX).ok).toBe(true);
  });

  it('names an unknown key of an anomaly and an unknown top-level key', () => {
    expect(errorsOf(answer({ ...GOOD, bogus: 1 }))).toEqual(['anomalies[0].bogus: unknown key']);
    expect(errorsOf({ ...answer(), findings: [] })).toEqual(['findings: unknown key']);
  });

  it('names an unknown key of the reviewer', () => {
    expect(errorsOf({ reviewer: { model: 'm', who: 'x' }, anomalies: [] })).toEqual(['reviewer.who: unknown key']);
  });

  it('refuses a kind it does not know and an empty suggestion, each at its path', () => {
    const kind = errorsOf(answer({ ...GOOD, kind: 'bug' }));
    expect(kind).toHaveLength(1);
    expect(kind[0]).toMatch(/^anomalies\[0\]\.kind: /);
    const suggestion = errorsOf(answer({ ...GOOD, suggestion: '' }));
    expect(suggestion).toHaveLength(1);
    expect(suggestion[0]).toMatch(/^anomalies\[0\]\.suggestion: /);
  });

  it.each([
    ['evidence', 'anomalies[0].evidence: missing: say what happens (the requests and the numbers)'],
    ['cause', 'anomalies[0].cause: missing: say why it happens'],
    ['suggestion', 'anomalies[0].suggestion: missing: say what to do about it'],
  ])('names what is missing when an anomaly has no %s, an empty one or one of blanks only', (key, line) => {
    const without = Object.fromEntries(Object.entries(GOOD).filter(([k]) => k !== key));
    for (const anomaly of [without, { ...GOOD, [key]: '' }, { ...GOOD, [key]: ' \n\t ' }]) expect(errorsOf(answer(anomaly))).toEqual([line]);
  });

  it.each(['regression', 'n-plus-one', 'waterfall', 'over-fetch', 'purpose-mismatch', 'cache-miss', 'other'])('accepts the kind %s', (kind) => {
    expect(validateAnalysisAnswer(answer({ ...GOOD, kind }), CTX).ok).toBe(true);
  });

  const cites = (n: number): string[] => Array.from({ length: n }, () => 'F1');
  it.each([
    ['title', 'anomalies[0].title', (n: number) => ({ ...GOOD, title: 'x'.repeat(n) }), 120, 121],
    ['evidence', 'anomalies[0].evidence', (n: number) => ({ ...GOOD, evidence: 'x'.repeat(n) }), 1000, 1001],
    ['suggestion', 'anomalies[0].suggestion', (n: number) => ({ ...GOOD, suggestion: 'x'.repeat(n) }), 500, 501],
    ['cause', 'anomalies[0].cause', (n: number) => ({ ...GOOD, cause: 'x'.repeat(n) }), 500, 501],
    ['cites', 'anomalies[0].cites', (n: number) => ({ ...GOOD, cites: cites(n) }), 10, 11],
    ['a cite', 'anomalies[0].cites[0]', (n: number) => ({ ...GOOD, cites: ['F'.repeat(n)] }), 500, 501],
    ['route', 'anomalies[0].route', (n: number) => ({ ...GOOD, route: '/'.repeat(n) }), 500, 501],
  ])('limits the %s: the last length that fits is accepted and one more is refused at its path', (_name, path, make, fits, over) => {
    const ctx = { ...CTX, routes: [...CTX.routes, '/'.repeat(500), '/'.repeat(501)], citable: [...CTX.citable, 'F'.repeat(500), 'F'.repeat(501)] };
    expect(validateAnalysisAnswer(answer(make(fits)), ctx).ok).toBe(true);
    const refused = validateAnalysisAnswer(answer(make(over)), ctx);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.some((line) => line.startsWith(`${path}: `))).toBe(true);
  });

  it('limits the anomalies to 100', () => {
    expect(validateAnalysisAnswer(answer(...Array.from({ length: 100 }, () => GOOD)), CTX).ok).toBe(true);
    const refused = errorsOf(answer(...Array.from({ length: 101 }, () => GOOD)));
    expect(refused.some((line) => line.startsWith('anomalies: '))).toBe(true);
  });

  it('limits the reviewer text: 200 for the model and 100 for the harness', () => {
    expect(validateAnalysisAnswer({ reviewer: { model: 'm'.repeat(200), harness: 'h'.repeat(100) }, anomalies: [] }, CTX).ok).toBe(true);
    expect(errorsOf({ reviewer: { model: 'm'.repeat(201) }, anomalies: [] })[0]).toMatch(/^reviewer\.model: /);
    expect(errorsOf({ reviewer: { harness: 'h'.repeat(101) }, anomalies: [] })[0]).toMatch(/^reviewer\.harness: /);
  });

  it('lists the hints first, routes then cites, then the other lines in anomaly order', () => {
    expect(errorsOf(answer({ ...GOOD, route: '/nope' }, { ...GOOD, cites: ['zzz'] }))).toEqual([
      'routes of this run: /about, /pricing',
      CITES_HINT,
      'anomalies[0].route: "/nope" is not a route of this run',
      'anomalies[1].cites[0]: "zzz" is not a flag id or a file of this pack',
    ]);
  });

  it('puts the lines of one anomaly in the order of the schema, route, viewport, cites', () => {
    expect(errorsOf(answer({ ...GOOD, route: '/nope', viewport: 999, cites: ['zzz'] }))).toEqual([
      'routes of this run: /about, /pricing',
      CITES_HINT,
      'anomalies[0].route: "/nope" is not a route of this run',
      'anomalies[0].viewport: 999 is not a width of this run (widths: 375, 1440)',
      'anomalies[0].cites[0]: "zzz" is not a flag id or a file of this pack',
    ]);
  });

  it('says "none" when the run has no routes and cuts a long list at 20', () => {
    expect(errorsOf(answer(GOOD), { ...CTX, routes: [] })[0]).toBe('routes of this run: none');
    const routes = Array.from({ length: 22 }, (_v, i) => `/r${i}`);
    expect(errorsOf(answer(GOOD), { ...CTX, routes })[0]).toBe(`routes of this run: ${routes.slice(0, 20).join(', ')}, and 2 more`);
  });

  it.each([[null], [[]], ['x'], [3]])('refuses %j as the whole answer, at (root)', (raw) => {
    const errors = errorsOf(raw);
    expect(errors[0]).toMatch(/^\(root\): /);
  });
});

describe('analysisAnswerJsonSchema', () => {
  it('closes the root and the anomaly, and requires cites, cause and suggestion', () => {
    const schema = analysisAnswerJsonSchema() as {
      additionalProperties?: unknown;
      properties: { anomalies: { items: { additionalProperties?: unknown; required: string[] } } };
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.anomalies.items.additionalProperties).toBe(false);
    expect(schema.properties.anomalies.items.required).toEqual(expect.arrayContaining(['cites', 'cause', 'suggestion']));
  });
});

const minimalReport = (): Report => ({
  schemaVersion: 1,
  tool: { name: 'smokejumper', version: '0.0.0' },
  run: { id: '20261203-120000-abcd', mode: 'crawl', startedAt: '2026-12-03T12:00:00.000Z', durationMs: 1234, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
  summary: {
    exitCode: 0, pages: 1, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0,
    flows: { passed: 0, healed: 0, failed: 0, skipped: 0 }, judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
    modelCalls: 0, costUsd: 0, budgetExhausted: false,
  },
  pages: [],
  findings: [],
  flows: [],
  judgments: [],
  newRoutes: [],
  warnings: [],
});

// as report.json holds one: the cause stands behind the evidence, not in a key of its own
const { cause: _cause, ...STORED } = GOOD;

describe('ReportSchema and report.analysis', () => {
  const analysis = { reviewer: {}, ingestedAt: '2026-12-13T10:20:00.000Z', compare: null, anomalies: [STORED] };

  it('keeps report.analysis', () => {
    expect(ReportSchema.parse({ ...minimalReport(), analysis }).analysis).toEqual(analysis);
  });

  it('drops a key a newer writer added to a stored anomaly and takes text of any length', () => {
    const parsed = ReportSchema.parse({ ...minimalReport(), analysis: { ...analysis, anomalies: [{ ...STORED, later: true, title: 'x'.repeat(500) }] } });
    const anomaly = parsed.analysis?.anomalies[0];
    expect(anomaly).toBeDefined();
    expect(anomaly && 'later' in anomaly).toBe(false);
    expect(anomaly?.title).toBe('x'.repeat(500));
  });

  it('refuses a stored anomaly whose kind it does not know', () => {
    expect(ReportSchema.safeParse({ ...minimalReport(), analysis: { ...analysis, anomalies: [{ ...GOOD, kind: 'bug' }] } }).success).toBe(false);
  });

  it('reads a report without analysis (control)', () => {
    expect('analysis' in ReportSchema.parse(minimalReport())).toBe(false);
  });
});
