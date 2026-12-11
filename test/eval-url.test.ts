import { describe, expect, it } from 'vitest';
import { anonymousCrawlTarget, isMeasured, parseEvalArgs, parseLabels, parseUrlEval, scoreLabels, summarizeUrlRun, unmeasuredReasons, type UrlEval, type UrlFinding, type UrlRunReport } from '../scripts/eval-url.ts';

const finding = (over: Partial<UrlFinding> = {}): UrlFinding => ({
  fingerprint: 'fp-1',
  groupKey: 'group-a',
  source: 'overflow',
  severity: 'medium',
  status: 'new',
  gating: true,
  route: '/a',
  message: 'Text is clipped',
  ...over,
});
const page = (route: string, viewport = 1440) => ({ route, url: `https://example.test${route}`, viewport });
const skippedPage = (route: string, viewport = 1440) => ({ ...page(route, viewport), skipped: 'time' as const });
const incompletePage = (route: string, viewport: number, incomplete: string[]) => ({ ...page(route, viewport), incomplete });
const MINUTE = 60_000;

describe('summarizeUrlRun', () => {
  // Meval1 review #10 (D178): the record is written to eval-url.json and the job summary; a token in the URL is a secret
  it.each([
    ['a token in the query', 'https://example.test/?token=s3cret&page=2', 'https://example.test/?token=REDACTED&page=2'],
    ['an access token in the fragment', 'https://example.test/cb#access_token=s3cret', 'https://example.test/cb#access_token=REDACTED'],
    ['a signature in an S3-style URL', 'https://b.example.test/o?X-Amz-Signature=s3cret&X-Amz-Expires=60', 'https://b.example.test/o?X-Amz-Signature=REDACTED&X-Amz-Expires=60'],
  ])('writes the url with %s redacted', (_name, url, expected) => {
    const s = summarizeUrlRun(url, { exitCode: 0, findings: [], pages: [page('/a')] }, MINUTE);
    expect(s.url).toBe(expected);
    expect(JSON.stringify(s)).not.toContain('s3cret');
  });

  it('writes an ordinary url as it is (control)', () => {
    expect(summarizeUrlRun('https://example.test/shop?tab=2&page=3', { exitCode: 0, findings: [], pages: [page('/a')] }, MINUTE).url).toBe('https://example.test/shop?tab=2&page=3');
  });

  it('does not count a route whose every pass was skipped for the time budget, and reports it as skipped', () => {
    const report: UrlRunReport = { exitCode: 0, findings: [], pages: [page('/a', 375), page('/a', 1440), skippedPage('/b', 375), skippedPage('/b', 1440)] };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.pages).toBe(1);
    expect(s.skippedPages).toBe(1);
    expect(s.pagesPerMinute).toBe(1);
    expect(s.perPage.map((p) => p.route)).toEqual(['/a']);
  });

  it('counts a route checked at one viewport and skipped at another as checked', () => {
    const report: UrlRunReport = { exitCode: 0, findings: [], pages: [page('/a', 375), skippedPage('/a', 1440)] };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.pages).toBe(1);
    expect(s.skippedPages).toBe(0);
  });

  it('counts a checked route once when a skipped pass is listed before the pass that ran', () => {
    const report: UrlRunReport = { exitCode: 0, findings: [], pages: [skippedPage('/a', 375), page('/a', 1440)] };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.perPage).toEqual([{ route: '/a', url: 'https://example.test/a', findings: 0 }]);
    expect(s.pages).toBe(1);
  });

  it('counts a page once however many viewports it ran at, and reports pages per minute from the wall time', () => {
    const report: UrlRunReport = { exitCode: 0, findings: [], pages: [page('/a', 375), page('/a', 1440), page('/b', 375), page('/b', 1440)] };
    const s = summarizeUrlRun('https://example.test/', report, 30_000);
    expect(s.pages).toBe(2);
    expect(s.wallMs).toBe(30_000);
    expect(s.pagesPerMinute).toBe(4);
  });

  it('lists findings per page, including a page with none', () => {
    const report: UrlRunReport = { exitCode: 0,
      findings: [finding({ fingerprint: 'f1', route: '/a' }), finding({ fingerprint: 'f2', route: '/a', source: 'a11y' }), finding({ fingerprint: 'f3', route: '/b' })],
      pages: [page('/a'), page('/b'), page('/c')],
    };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.perPage).toEqual([
      { route: '/a', url: 'https://example.test/a', findings: 2 },
      { route: '/b', url: 'https://example.test/b', findings: 1 },
      { route: '/c', url: 'https://example.test/c', findings: 0 },
    ]);
  });

  it('counts distinct template groups: one defect repeated on three routes is one group', () => {
    const report: UrlRunReport = { exitCode: 0,
      findings: [
        finding({ fingerprint: 'f1', route: '/a', groupKey: 'shared' }),
        finding({ fingerprint: 'f2', route: '/b', groupKey: 'shared' }),
        finding({ fingerprint: 'f3', route: '/c', groupKey: 'shared' }),
        finding({ fingerprint: 'f4', route: '/a', groupKey: 'other' }),
      ],
      pages: [page('/a'), page('/b'), page('/c')],
    };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.templateGroups).toBe(2);
    expect(s.findings).toHaveLength(4);
  });

  it('treats a finding without a groupKey (an old report) as its own group', () => {
    const report: UrlRunReport = { exitCode: 0,
      findings: [finding({ fingerprint: 'f1', groupKey: undefined }), finding({ fingerprint: 'f2', groupKey: undefined, route: '/b' })],
      pages: [page('/a'), page('/b')],
    };
    expect(summarizeUrlRun('https://example.test/', report, MINUTE).templateGroups).toBe(2);
  });

  it('leaves suppressed findings out of the per-page and group counts but keeps them in the findings list', () => {
    const report: UrlRunReport = { exitCode: 0,
      findings: [finding({ fingerprint: 'f1', status: 'suppressed', groupKey: 'quiet' }), finding({ fingerprint: 'f2', groupKey: 'loud' })],
      pages: [page('/a')],
    };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.templateGroups).toBe(1);
    expect(s.perPage).toEqual([{ route: '/a', url: 'https://example.test/a', findings: 1 }]);
    expect(s.findings.map((f) => f.fingerprint)).toEqual(['f1', 'f2']);
  });

  it('reports zero pages per minute for a zero wall time instead of dividing by zero', () => {
    const s = summarizeUrlRun('https://example.test/', { exitCode: 0, findings: [], pages: [page('/a')] }, 0);
    expect(s.pagesPerMinute).toBe(0);
  });

  it('records the exit code, and counts a page whose check threw once however many viewports it ran at', () => {
    const report: UrlRunReport = {
      exitCode: 3,
      findings: [],
      pages: [incompletePage('/a', 375, ['a11y']), incompletePage('/a', 1440, ['a11y', 'vitals']), page('/b', 375), incompletePage('/c', 375, ['console'])],
    };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s.exitCode).toBe(3);
    expect(s.incompletePages).toBe(2);
  });

  it('records no incomplete page for a pass whose incomplete list is empty or absent', () => {
    const report: UrlRunReport = { exitCode: 1, findings: [finding()], pages: [page('/a'), incompletePage('/b', 1440, [])] };
    const s = summarizeUrlRun('https://example.test/', report, MINUTE);
    expect(s).toMatchObject({ exitCode: 1, incompletePages: 0 });
  });

  it('records whether the time budget ran out, and false when the report says it did not or says nothing', () => {
    const base = { exitCode: 0, findings: [], pages: [page('/a')] };
    expect(summarizeUrlRun('https://example.test/', { ...base, budgetExhausted: true }, MINUTE).budgetExhausted).toBe(true);
    expect(summarizeUrlRun('https://example.test/', { ...base, budgetExhausted: false }, MINUTE).budgetExhausted).toBe(false);
    expect(summarizeUrlRun('https://example.test/', base, MINUTE).budgetExhausted).toBe(false);
  });

  it('carries the fingerprint and the fields a reviewer needs to label a finding', () => {
    const report: UrlRunReport = { exitCode: 0, findings: [finding({ fingerprint: 'abc', selector: 'li.card', severity: 'high' })], pages: [page('/a')] };
    expect(summarizeUrlRun('https://example.test/', report, MINUTE).findings).toEqual([
      { fingerprint: 'abc', groupKey: 'group-a', source: 'overflow', severity: 'high', status: 'new', gating: true, route: '/a', message: 'Text is clipped', selector: 'li.card' },
    ]);
  });
});

describe('parseUrlEval', () => {
  // a complete report as `eval --url` wrote it, read back from JSON
  const written = (): Record<string, unknown> =>
    JSON.parse(
      JSON.stringify(
        summarizeUrlRun('https://example.test/', { exitCode: 1, findings: [finding({ selector: 'li.card' }), finding({ fingerprint: 'fp-2', status: 'suppressed', gating: false })], pages: [page('/a')] }, MINUTE),
      ),
    );

  it('returns the summary of a complete report unchanged', () => {
    const raw = written();
    expect(parseUrlEval(raw)).toEqual({ summary: raw });
  });

  it('accepts a report without budgetExhausted, as one written before D194', () => {
    const raw = written();
    delete raw.budgetExhausted;
    const parsed = parseUrlEval(raw);
    expect('summary' in parsed ? parsed.summary.budgetExhausted : 'error').toBe(false);
    expect(isMeasured((parsed as { summary: UrlEval }).summary)).toBe(true);
  });

  it('names url when the report is an empty object', () => {
    const parsed = parseUrlEval({});
    expect('error' in parsed ? parsed.error : '').toContain('"url"');
  });

  it.each(['url', 'pages', 'skippedPages', 'exitCode', 'incompletePages', 'wallMs', 'pagesPerMinute', 'templateGroups', 'findings'])('names %s when it is missing', (field) => {
    const raw = written();
    delete raw[field];
    const parsed = parseUrlEval(raw);
    expect('error' in parsed ? parsed.error : '').toContain(`"${field}"`);
  });

  it('names the field when a number is a string', () => {
    const parsed = parseUrlEval({ ...written(), pages: '4' });
    expect('error' in parsed ? parsed.error : '').toContain('"pages" must be a number');
  });

  it('names budgetExhausted when it is present and not a boolean', () => {
    const parsed = parseUrlEval({ ...written(), budgetExhausted: 'yes' });
    expect('error' in parsed ? parsed.error : '').toContain('"budgetExhausted" must be a boolean');
  });

  it.each([[null], [[]], ['text'], [7]])('rejects a report that is not an object (%j)', (raw) => {
    expect('error' in parseUrlEval(raw)).toBe(true);
  });

  it.each([
    ['fingerprint', 7],
    ['source', undefined],
    ['severity', null],
    ['route', 3],
    ['message', {}],
    ['status', 'resolved'],
    ['gating', 'true'],
  ])('names the finding and its field %s when its value is %j', (field, value) => {
    const raw = written();
    const findings = raw.findings as Array<Record<string, unknown>>;
    findings[1] = { ...findings[1], [field]: value };
    const parsed = parseUrlEval(raw);
    expect('error' in parsed ? parsed.error : '').toContain(`findings[1]: "${field}"`);
  });

  it('rejects a finding that is not an object', () => {
    const parsed = parseUrlEval({ ...written(), findings: [null] });
    expect('error' in parsed ? parsed.error : '').toContain('findings[0] must be an object');
  });
});

describe('parseLabels', () => {
  it('reads a list of fingerprint and label pairs', () => {
    expect(parseLabels([{ fingerprint: 'a', label: 'real' }, { fingerprint: 'b', label: 'false-positive' }])).toEqual({
      labels: [
        { fingerprint: 'a', label: 'real' },
        { fingerprint: 'b', label: 'false-positive' },
      ],
    });
  });

  it.each([
    ['not a list', { fingerprint: 'a', label: 'real' }, /must be a list/],
    ['an entry that is not an object', ['a'], /entry 0 must be an object/],
    ['a missing fingerprint', [{ label: 'real' }], /entry 0: "fingerprint" must be a non-empty string/],
    ['an empty fingerprint', [{ fingerprint: '', label: 'real' }], /entry 0: "fingerprint" must be a non-empty string/],
    ['an unknown label', [{ fingerprint: 'a', label: 'maybe' }], /entry 0: "label" must be "real" or "false-positive" \(got "maybe"\)/],
    ['an unknown key', [{ fingerprint: 'a', label: 'real', note: 'x' }], /entry 0: unknown key "note"; accepted: fingerprint, label/],
    ['two conflicting labels for one fingerprint', [{ fingerprint: 'a', label: 'real' }, { fingerprint: 'a', label: 'false-positive' }], /entry 1: "a" is labelled both/],
  ])('rejects %s', (_name, raw, message) => {
    const result = parseLabels(raw);
    expect(result).toHaveProperty('error');
    expect((result as { error: string }).error).toMatch(message);
  });

  it('accepts the same fingerprint twice with the same label', () => {
    expect(parseLabels([{ fingerprint: 'a', label: 'real' }, { fingerprint: 'a', label: 'real' }])).toEqual({
      labels: [{ fingerprint: 'a', label: 'real' }],
    });
  });

  it('accepts an empty list', () => {
    expect(parseLabels([])).toEqual({ labels: [] });
  });
});

describe('scoreLabels', () => {
  const run = (fingerprints: string[], pages: number, over: Partial<UrlFinding> = {}, exitCode = 0) =>
    summarizeUrlRun(
      'https://example.test/',
      {
        exitCode,
        findings: fingerprints.map((fp, i) => finding({ fingerprint: fp, route: `/p${i}`, ...over })),
        pages: Array.from({ length: pages }, (_, i) => page(`/p${i}`)),
      },
      MINUTE,
    );

  it('computes false positives per 20 pages: 3 false positives over 40 pages is 1.5, above the target', () => {
    const s = run(['a', 'b', 'c', 'd'], 40);
    const score = scoreLabels(s, [
      { fingerprint: 'a', label: 'false-positive' },
      { fingerprint: 'b', label: 'false-positive' },
      { fingerprint: 'c', label: 'false-positive' },
      { fingerprint: 'd', label: 'real' },
    ]);
    expect(score).toMatchObject({ falsePositives: 3, real: 1, unlabelled: 0, unknownLabels: [], pages: 40, falsePositivesPer20Pages: 1.5, targetMet: false });
  });

  it('meets the target below 1 per 20 pages: 1 false positive over 40 pages is 0.5', () => {
    const score = scoreLabels(run(['a'], 40), [{ fingerprint: 'a', label: 'false-positive' }]);
    expect(score).toMatchObject({ falsePositivesPer20Pages: 0.5, targetMet: true });
  });

  it('misses the target at exactly 1 per 20 pages, because the target is under 1', () => {
    const score = scoreLabels(run(['a'], 20), [{ fingerprint: 'a', label: 'false-positive' }]);
    expect(score).toMatchObject({ falsePositivesPer20Pages: 1, targetMet: false });
  });

  it('meets the target with no false positive', () => {
    const score = scoreLabels(run(['a'], 20), [{ fingerprint: 'a', label: 'real' }]);
    expect(score).toMatchObject({ falsePositives: 0, real: 1, falsePositivesPer20Pages: 0, targetMet: true });
  });

  it('counts findings nobody labelled and labels that match no finding, so a short label file is visible', () => {
    const score = scoreLabels(run(['a', 'b'], 20), [{ fingerprint: 'a', label: 'real' }, { fingerprint: 'gone', label: 'false-positive' }]);
    expect(score).toMatchObject({ falsePositives: 0, real: 1, unlabelled: 1, unknownLabels: ['gone'] });
  });

  it('does not count a false-positive label on a suppressed finding, and lists it as matching no live finding', () => {
    const score = scoreLabels(run(['a'], 20, { status: 'suppressed' }), [{ fingerprint: 'a', label: 'false-positive' }]);
    expect(score).toMatchObject({ falsePositives: 0, real: 0, unlabelled: 0, unknownLabels: ['a'], falsePositivesPer20Pages: 0 });
  });

  it('scores over checked pages only: 3 false positives over 20 checked and 60 skipped pages is 3, not 0.75', () => {
    const checked = Array.from({ length: 20 }, (_, i) => page(`/p${i}`));
    const skipped = Array.from({ length: 60 }, (_, i) => skippedPage(`/s${i}`));
    const s = summarizeUrlRun(
      'https://example.test/',
      { exitCode: 3, findings: ['a', 'b', 'c'].map((fp, i) => finding({ fingerprint: fp, route: `/p${i}` })), pages: [...checked, ...skipped] },
      MINUTE,
    );
    const score = scoreLabels(s, ['a', 'b', 'c'].map((fingerprint) => ({ fingerprint, label: 'false-positive' as const })));
    expect(score).toMatchObject({ pages: 20, falsePositivesPer20Pages: 3, targetMet: false });
    expect(s.skippedPages).toBe(60);
  });

  describe('a crawl that did not complete is not a measurement', () => {
    const real = [{ fingerprint: 'a', label: 'real' as const }];

    it('does not meet the target after an exit 3 crawl that found nothing wrong, and says it was not measured', () => {
      const score = scoreLabels(run(['a'], 40, {}, 3), real);
      expect(score).toMatchObject({ falsePositivesPer20Pages: 0, measured: false, targetMet: false });
    });

    it('does not meet the target when a check threw on a page, though findings made the exit code 1', () => {
      const s = summarizeUrlRun('https://example.test/', { exitCode: 1, findings: [finding()], pages: [page('/a'), incompletePage('/b', 1440, ['a11y'])] }, MINUTE);
      expect(scoreLabels(s, real)).toMatchObject({ measured: false, targetMet: false });
    });

    it('does not meet the target when the time budget ran out, though a gating finding made the exit code 1', () => {
      const s = summarizeUrlRun('https://example.test/', { exitCode: 1, budgetExhausted: true, findings: [finding()], pages: [page('/a'), page('/b')] }, MINUTE);
      expect(scoreLabels(s, real)).toMatchObject({ measured: false, targetMet: false });
    });

    it('does not meet the target when the time budget ran out and nothing was found (exit 0)', () => {
      const s = summarizeUrlRun('https://example.test/', { exitCode: 0, budgetExhausted: true, findings: [], pages: [page('/a')] }, MINUTE);
      expect(scoreLabels(s, [])).toMatchObject({ measured: false, targetMet: false });
    });

    it('measures a crawl that completed, with findings or without', () => {
      expect(scoreLabels(run(['a'], 40, {}, 1), real)).toMatchObject({ measured: true, targetMet: true });
      expect(scoreLabels(run([], 40, {}, 0), [])).toMatchObject({ measured: true, targetMet: true });
    });

    it.each([
      ['an interrupted crawl (130)', 130],
      ['a crawl the CLI died on a signal for (-1)', -1],
      ['a crawl that stopped on an error (2)', 2],
    ])('does not meet the target after %s that left a parseable report', (_name, exitCode) => {
      expect(scoreLabels(run(['a'], 40, {}, exitCode), real)).toMatchObject({ measured: false, targetMet: false });
    });
  });

  describe('why a crawl is not a measurement', () => {
    const ok = { incompletePages: 0, budgetExhausted: false };

    it.each([
      ['130 (interrupted)', 130, ['exit 130']],
      ['3', 3, ['exit 3']],
      ['2', 2, ['exit 2']],
      ['-1 (died on a signal)', -1, ['the CLI died on a signal']],
      ['0', 0, []],
      ['1', 1, []],
    ])('names exit %s', (_name, exitCode, expected) => {
      expect(unmeasuredReasons({ exitCode, ...ok })).toEqual(expected);
    });

    it('lists an exit code and the other causes together, in a fixed order', () => {
      expect(unmeasuredReasons({ exitCode: 130, incompletePages: 2, budgetExhausted: true })).toEqual([
        'exit 130',
        'a check threw on 2 page(s)',
        'the time budget ran out',
      ]);
    });
  });

  it('gives no rate and an unmet target when the crawl reached no page', () => {
    const score = scoreLabels(run([], 0), []);
    expect(score).toMatchObject({ pages: 0, falsePositivesPer20Pages: null, targetMet: false });
  });
});

describe('parseEvalArgs', () => {
  it('reads no flags as the fixture eval', () => {
    expect(parseEvalArgs([])).toEqual({});
  });

  it('reads --url and --labels, as separate values or with =', () => {
    expect(parseEvalArgs(['--url', 'https://example.test/', '--labels', 'labels.json'])).toEqual({ url: 'https://example.test/', labels: 'labels.json' });
    expect(parseEvalArgs(['--url=https://example.test/', '--labels=labels.json'])).toEqual({ url: 'https://example.test/', labels: 'labels.json' });
  });

  it.each([
    ['an unknown flag', ['--nope'], /unknown flag "--nope"; accepted: --url, --labels/],
    ['a stray argument', ['https://example.test/'], /unexpected argument "https:\/\/example.test\/"; accepted flags: --url, --labels/],
    ['--url without a value', ['--url'], /--url needs a value/],
    ['--labels without a value', ['--url', 'https://example.test/', '--labels'], /--labels needs a value/],
    ['a --url that is not http(s)', ['--url', 'ftp://example.test/'], /--url must be an http\(s\) URL \(got "ftp:\/\/example.test\/"\)/],
    ['a --url that is not a URL', ['--url', 'example'], /--url must be an http\(s\) URL \(got "example"\)/],
    ['--labels without --url', ['--labels', 'labels.json'], /--labels needs --url/],
    ['--url followed by another flag', ['--url', '--labels', 'labels.json'], /--url needs a value/],
    ['--labels followed by another flag', ['--url', 'https://example.test/', '--labels', '--url', 'https://other.test/'], /--labels needs a value/],
    ['--url given twice', ['--url', 'https://a.test/', '--url', 'https://b.test/'], /--url given more than once/],
    ['--labels given twice', ['--url', 'https://a.test/', '--labels', 'x.json', '--labels=y.json'], /--labels given more than once/],
    ['a --url with user info', ['--url', 'https://user:secret@example.test/'], /must not contain a user name or password/],
    ['an ftp --url with user info (the scheme error must not echo it)', ['--url', 'ftp://user:secret@example.test/'], /must not contain a user name or password/],
    ['a --url that is not a URL but holds an @', ['--url', 'user:secret@example'], /--url must be an http\(s\) URL$/],
    ['a --url with only a user name', ['--url=https://user@example.test/'], /must not contain a user name or password/],
    ['a --url that is not http(s) and carries a token in its query (the message redacts it)', ['--url', 'ftp://example.test/?token=secret1'], /--url must be an http\(s\) URL \(got "ftp:\/\/example.test\/\?token=REDACTED"\)/],
  ])('rejects %s', (_name, argv, message) => {
    const result = parseEvalArgs(argv);
    expect(result).toHaveProperty('error');
    expect((result as { error: string }).error).toMatch(message);
    expect((result as { error: string }).error).not.toContain('secret');
    expect((result as { error: string }).error).not.toContain('user@');
  });

  it('still takes a value with = that starts with --', () => {
    expect(parseEvalArgs(['--url=https://example.test/', '--labels=--odd.json'])).toEqual({ url: 'https://example.test/', labels: '--odd.json' });
  });
});

describe('anonymousCrawlTarget', () => {
  it('blanks the developer headers and model key so the crawl sends nothing from the environment', () => {
    const target = anonymousCrawlTarget('https://other.test/a', '/tmp/x');
    expect(target.env.SMOKEJUMPER_HEADERS).toBe('');
    expect(target.env.SMOKEJUMPER_API_KEY).toBe('');
    expect(target.startURL).toBe('https://other.test/a');
    expect(target.baseURL).toBe('https://other.test');
    expect(target.dir).toBe('/tmp/x');
    expect(target.name).toBe('https://other.test/a');
  });

  // the name heads the stderr block and an error line of eval; the crawl itself needs the real URL
  it('names the target with the token redacted and still crawls the real url', () => {
    const target = anonymousCrawlTarget('https://other.test/a?token=s3cret', '/tmp/x');
    expect(target.name).toBe('https://other.test/a?token=REDACTED');
    expect(target.startURL).toBe('https://other.test/a?token=s3cret');
  });
});
