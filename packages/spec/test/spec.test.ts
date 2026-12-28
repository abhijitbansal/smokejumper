import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSpec, serializeSpec, SPEC_KEY_ORDER, SpecError } from '../src/index';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'fixtures');
const planFile = join(root, 'plan-example.md');
const planText = readFileSync(planFile, 'utf8');

const minimal = (extra = '') => `---\nroute: /x\npurpose: p\n${extra}---\n`;
const parse = (text: string) => parseSpec(text, join(root, 'x.md'), root);
const failure = (text: string): SpecError => {
  try {
    parse(text);
  } catch (e) {
    expect(e).toBeInstanceOf(SpecError);
    return e as SpecError;
  }
  throw new Error('expected parseSpec to throw');
};

describe('parseSpec', () => {
  it('accepts the PLAN.md example', () => {
    const { spec, warnings } = parseSpec(planText, planFile, root);
    expect(spec.id).toBe('plan-example');
    expect(spec.relFile).toBe('plan-example.md');
    expect(spec.frontmatter.status).toBe('approved');
    expect(spec.frontmatter.route).toBe('/checkout');
    expect(spec.frontmatter.checks.overflow?.ignore[0]?.pattern).toBe('.order-summary-table');
    expect(spec.frontmatter.flows[0]?.steps).toHaveLength(3);
    expect(spec.body.trim()).toBe(
      'Notes for the model: the coupon field is intentionally hidden for guests.',
    );
    expect(warnings).toHaveLength(3);
    expect(warnings.every((w) => w.message.includes('no reason'))).toBe(true);
  });

  it('maps keys to file lines', () => {
    const { spec } = parseSpec(planText, planFile, root);
    expect(spec.lines.route).toBe(2);
    expect(spec.lines['flows.0.steps.2']).toBe(15);
    expect(spec.lines['invariants.1']).toBe(19);
    expect(spec.lines['checks.console.ignore.0']).toBe(23);
  });

  it('rejects unknown keys and lists accepted ones', () => {
    const err = failure(minimal('checks: { overflw: {} }\n'));
    expect(err.message).toContain('overflw');
    expect(err.message).toContain(
      'overflow, duplicate-requests, console, failed-requests, a11y, broken-links, perf, security',
    );
    expect(err.line).toBe(4);
    const top = failure(minimal('bogus: 1\n'));
    expect(top.message).toContain('bogus');
    expect(top.message).toContain('route, url, purpose');
    expect(top.line).toBe(4);
  });

  it('accepts checks.duplicate-requests.crossOrigin: true, keeps it through serializeSpec, and defaults it to absent', () => {
    const { spec } = parse(minimal('checks:\n  duplicate-requests:\n    crossOrigin: true\n    allow: [{ pattern: "GET /api/cart", reason: "known" }]\n'));
    expect(spec.frontmatter.checks['duplicate-requests']).toEqual({ crossOrigin: true, allow: [{ pattern: 'GET /api/cart', reason: 'known' }] });
    const again = parse(serializeSpec(spec.frontmatter, spec.body)).spec;
    expect(again.frontmatter.checks['duplicate-requests']).toEqual({ crossOrigin: true, allow: [{ pattern: 'GET /api/cart', reason: 'known' }] });
    const plain = parse(minimal('checks:\n  duplicate-requests:\n    allow: ["GET /api/cart"]\n')).spec;
    expect(plain.frontmatter.checks['duplicate-requests']?.crossOrigin).toBeUndefined();
  });

  it('rejects a non-boolean crossOrigin, and crossOrigin on any other check, listing the accepted keys', () => {
    const wrongType = failure(minimal('checks:\n  duplicate-requests:\n    crossOrigin: "yes"\n'));
    expect(wrongType.message).toContain('crossOrigin');
    expect(wrongType.line).toBe(6);
    const elsewhere = failure(minimal('checks:\n  console:\n    crossOrigin: true\n'));
    expect(elsewhere.message).toContain('unknown key "crossOrigin" in checks.console; accepted keys: ignore');
    const typo = failure(minimal('checks:\n  duplicate-requests:\n    crossorigin: true\n'));
    expect(typo.message).toContain('unknown key "crossorigin" in checks.duplicate-requests; accepted keys: allow, crossOrigin');
  });

  it('tells a spec that sets checks.a11y.gate that the setting goes in the config', () => {
    const err = failure(minimal('checks:\n  a11y:\n    gate: true\n'));
    expect(err.message).toContain(
      'unknown key "gate" in checks.a11y; accepted keys: ignore (checks.a11y.gate is a setting of smokejumper.config.yaml, for every spec)',
    );
    expect(err.line).toBe(6);
  });

  it('accepts checks.perf.ignore entries and keeps them through serializeSpec', () => {
    const text = minimal('checks:\n  perf:\n    ignore:\n      - { pattern: "large-js /vendor/**", reason: "vendored" }\n');
    const { spec, warnings } = parse(text);
    expect(spec.frontmatter.checks.perf).toEqual({ ignore: [{ pattern: 'large-js /vendor/**', reason: 'vendored' }] });
    expect(warnings).toEqual([]);
    expect(parse(serializeSpec(spec.frontmatter, spec.body)).spec.frontmatter.checks.perf).toEqual(spec.frontmatter.checks.perf);
  });

  it('rejects an unknown perf rule at the line of the entry, listing the accepted rules', () => {
    const err = failure(minimal('checks:\n  perf:\n    ignore:\n      - big-js /a\n'));
    expect(err.message).toContain('unknown perf rule "big-js"');
    expect(err.message).toContain('accepted: oversized-image,');
    expect(err.line).toBe(7);
  });

  it('rejects blanket perf suppressions with the D28 reason', () => {
    for (const entry of ['"*"', '"* /a"', '"large-js **"']) {
      const err = failure(minimal(`checks:\n  perf:\n    ignore: [${entry}]\n`));
      expect(err.message, entry).toContain('D28');
      expect(err.line, entry).toBe(6);
    }
  });

  it('rejects checks.perf.allow, listing the accepted key', () => {
    const err = failure(minimal('checks:\n  perf:\n    allow: ["large-js /a"]\n'));
    expect(err.message).toContain('unknown key "allow" in checks.perf; accepted keys: ignore');
    expect(err.line).toBe(6);
  });

  it('rejects an unknown security rule at the line of the entry', () => {
    const err = failure(minimal('checks:\n  security:\n    ignore:\n      - missing-header\n'));
    expect(err.message).toContain('unknown security rule "missing-header"');
    expect(err.line).toBe(7);
  });

  it('rejects checks.security.allow, listing the accepted key', () => {
    const err = failure(minimal('checks:\n  security:\n    allow: ["x"]\n'));
    expect(err.message).toContain('unknown key "allow" in checks.security; accepted keys: ignore');
    expect(err.line).toBe(6);
  });

  it('accepts a checks.security.ignore entry and keeps it through serializeSpec', () => {
    const { spec } = parse(minimal('checks:\n  security:\n    ignore: ["missing-headers referrer-policy"]\n'));
    expect(spec.frontmatter.checks.security).toEqual({ ignore: [{ pattern: 'missing-headers referrer-policy' }] });
    const text = serializeSpec(spec.frontmatter, spec.body);
    expect(parse(text).spec.frontmatter.checks.security).toEqual(spec.frontmatter.checks.security);
    expect(serializeSpec(parse(text).spec.frontmatter, spec.body)).toBe(text);
  });

  describe('budgets', () => {
    const ALL = '  lcpMs: 2500\n  cls: 0.1\n  transferKb: 1500\n  requests: 80\n';

    it('parses all four keys to exactly that object, keeps them through serializeSpec and maps each key to its line', () => {
      const { spec } = parse(minimal(`budgets:\n${ALL}`));
      expect(spec.frontmatter.budgets).toEqual({ lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 });
      expect(spec.lines['budgets.requests']).toBe(8);
      expect(parse(serializeSpec(spec.frontmatter, spec.body)).spec.frontmatter.budgets).toEqual(spec.frontmatter.budgets);
    });

    it('is undefined when the spec has no budgets key', () => {
      expect(parse(minimal()).spec.frontmatter.budgets).toBeUndefined();
    });

    it('accepts the lowest value of each key: cls 0, requests 1, and a fraction of a millisecond', () => {
      const { spec } = parse(minimal('budgets:\n  lcpMs: 0.5\n  cls: 0\n  transferKb: 0.5\n  requests: 1\n'));
      expect(spec.frontmatter.budgets).toEqual({ lcpMs: 0.5, cls: 0, transferKb: 0.5, requests: 1 });
    });

    it('rejects an unknown key at the line of that key, listing the accepted ones', () => {
      const err = failure(minimal('budgets:\n  lcpMs: 1\n  lcp: 1\n'));
      expect(err.message).toContain('unknown key "lcp" in budgets; accepted keys: lcpMs, cls, transferKb, requests');
      expect(err.line).toBe(6);
    });

    it('rejects requests of 0 and of 2.5, and a non-positive lcpMs and transferKb, and a negative cls', () => {
      for (const [key, value] of [['requests', 0], ['requests', 2.5], ['lcpMs', 0], ['transferKb', 0], ['transferKb', -1], ['cls', -0.1]] as const) {
        const err = failure(minimal(`budgets:\n  ${key}: ${value}\n`));
        expect(err.message, `${key}: ${value}`).toContain(`x.md:5: budgets.${key}: `);
        expect(err.path, `${key}: ${value}`).toBe(`budgets.${key}`);
      }
    });

    it('rejects a string value', () => {
      expect(failure(minimal('budgets:\n  lcpMs: fast\n')).message).toContain('x.md:5: budgets.lcpMs: ');
    });
  });

  describe('summary, criticality, tags and reviewed (D330)', () => {
    const PLAIN = '---\nroute: /cart\npurpose: Show the cart.\nsources: []\nflows: []\ninvariants: []\nchecks: {}\nstatus: draft\n---\n';
    const ALL_FOUR =
      '---\nroute: /cart\npurpose: Show the cart.\nsummary: Lists the cart lines and takes payment.\ncriticality: high\ntags:\n  - checkout\n  - payments\n' +
      'sources: []\nflows: []\ninvariants: []\nchecks: {}\nstatus: draft\nreviewed:\n  at: 2026-12-19\n  model: claude-haiku-5-5\n---\n';

    it('a spec without the new keys parses to the same frontmatter as before and serialises to the same bytes', () => {
      const { spec } = parse(PLAIN);
      expect(spec.frontmatter).toEqual({ route: '/cart', purpose: 'Show the cart.', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' });
      expect('summary' in spec.frontmatter || 'criticality' in spec.frontmatter || 'tags' in spec.frontmatter || 'reviewed' in spec.frontmatter).toBe(false);
      expect(serializeSpec(spec.frontmatter, spec.body)).toBe(PLAIN);
    });

    it('a spec with all four keys round-trips, the keys written in SPEC_KEY_ORDER', () => {
      const { spec } = parse(ALL_FOUR);
      expect(spec.frontmatter).toEqual({
        route: '/cart',
        purpose: 'Show the cart.',
        summary: 'Lists the cart lines and takes payment.',
        criticality: 'high',
        tags: ['checkout', 'payments'],
        sources: [],
        flows: [],
        invariants: [],
        checks: {},
        status: 'draft',
        reviewed: { at: '2026-12-19', model: 'claude-haiku-5-5' },
      });
      expect(serializeSpec(spec.frontmatter, spec.body)).toBe(ALL_FOUR);
      expect(parse(serializeSpec(spec.frontmatter, spec.body)).spec.frontmatter).toEqual(spec.frontmatter);
    });

    it('SPEC_KEY_ORDER is the order the keys are written in', () => {
      expect(SPEC_KEY_ORDER).toEqual(['route', 'url', 'purpose', 'summary', 'criticality', 'tags', 'auth', 'redirectsTo', 'viewports', 'colorSchemes', 'sources', 'flows', 'invariants', 'review', 'checks', 'budgets', 'status', 'reviewed']);
    });

    it('an unquoted date in reviewed.at is read as the text 2026-12-19, not as a Date', () => {
      const at = parse(minimal('reviewed:\n  at: 2026-12-19\n')).spec.frontmatter.reviewed?.at;
      expect(typeof at).toBe('string');
      expect(at).toBe('2026-12-19');
    });

    it('keeps harness in reviewed and writes at, model, harness in that order', () => {
      const { spec } = parse(minimal('reviewed: { harness: claude-code, at: 2026-12-19, model: m }\n'));
      expect(spec.frontmatter.reviewed).toEqual({ at: '2026-12-19', model: 'm', harness: 'claude-code' });
      expect(serializeSpec(spec.frontmatter, '')).toContain('reviewed:\n  at: 2026-12-19\n  model: m\n  harness: claude-code\n');
    });

    it('maps the new keys to their file lines', () => {
      const { spec } = parse(minimal('summary: S\ncriticality: low\ntags: [a]\nreviewed:\n  at: 2026-12-19\n'));
      expect([spec.lines.summary, spec.lines.criticality, spec.lines.tags, spec.lines['reviewed.at']]).toEqual([4, 5, 6, 8]);
    });

    it.each([
      ['criticality: urgent', 'criticality', 'high, normal, low'],
      ['tags: [Checkout]', 'tags.0', 'lowercase letters, digits and "-"'],
      ['tags: [a, a]', 'tags.1', 'tag "a" is listed twice'],
      ['tags: [a,b,c,d,e,f,g,h,i,j,k]', 'tags', 'at most 10'],
      [`tags: [${'a'.repeat(33)}]`, 'tags.0', 'lowercase letters, digits and "-"'],
      ['reviewed: { at: 2026-02-30 }', 'reviewed.at', 'not a date'],
      ['reviewed: { at: 2026-12-19, by: x }', 'reviewed.by', 'unknown key "by"'],
      ['reviewed: { model: m }', 'reviewed.at', 'missing required key'],
      [`reviewed: { at: 2026-12-19, model: ${'m'.repeat(201)} }`, 'reviewed.model', 'at most 200'],
      [`reviewed: { at: 2026-12-19, harness: ${'h'.repeat(101)} }`, 'reviewed.harness', 'at most 100'],
      [`summary: ${'x'.repeat(1001)}`, 'summary', 'at most 1000'],
      ['summary: ""', 'summary', 'must not be empty'],
    ])('%s is an error at %s that says %s', (extra, path, says) => {
      const err = failure(minimal(`${extra}\n`));
      expect(err.line).toBe(4);
      expect(err.path).toBe(path);
      expect(err.message).toContain(says);
      expect(err.message).toContain('x.md:4: ');
    });

    it('exactly 1000 characters of summary, 10 tags of 32 characters, 200 of model and 100 of harness are accepted', () => {
      const tags = Array.from({ length: 10 }, (_, i) => 'abcdefghij'[i]!.repeat(32));
      const { spec } = parse(minimal(`summary: ${'x'.repeat(1000)}\ntags: [${tags.join(', ')}]\nreviewed: { at: 2026-12-19, model: ${'m'.repeat(200)}, harness: ${'h'.repeat(100)} }\n`));
      expect(spec.frontmatter.summary).toHaveLength(1000);
      expect(spec.frontmatter.tags).toEqual(tags);
      expect(spec.frontmatter.reviewed).toEqual({ at: '2026-12-19', model: 'm'.repeat(200), harness: 'h'.repeat(100) });
    });

    it('accepts the real leap day 2028-02-29 and refuses 2027-02-29', () => {
      expect(parse(minimal('reviewed: { at: 2028-02-29 }\n')).spec.frontmatter.reviewed?.at).toBe('2028-02-29');
      expect(failure(minimal('reviewed: { at: 2027-02-29 }\n')).message).toContain('not a date');
    });

    it('accepts each of the three criticality words and leaves it absent when the key is missing', () => {
      expect(['high', 'normal', 'low'].map((c) => parse(minimal(`criticality: ${c}\n`)).spec.frontmatter.criticality)).toEqual(['high', 'normal', 'low']);
      expect(parse(minimal()).spec.frontmatter.criticality).toBeUndefined();
    });

    it('the unknown-key error lists the four new keys among the accepted ones', () => {
      expect(failure(minimal('bogus: 1\n')).message).toContain(
        'route, url, purpose, summary, criticality, tags, auth, redirectsTo, viewports, colorSchemes, sources, flows, invariants, review, checks, budgets, status, reviewed',
      );
    });
  });

  it('rejects blanket suppressions with the D28 reason', () => {
    const cases = [
      'checks:\n  overflow:\n    ignore: ["*"]\n',
      'checks:\n  overflow:\n    ignore: [body]\n',
      'checks:\n  duplicate-requests:\n    allow: ["GET /**"]\n',
      'checks:\n  console:\n    ignore: ["/.*/"]\n',
      'checks:\n  broken-links:\n    ignore: ["/**"]\n',
      'checks:\n  a11y:\n    ignore: ["*"]\n',
    ];
    for (const c of cases) {
      const err = failure(minimal(c));
      expect(err.message, c).toContain('D28');
      expect(err.line, c).toBeGreaterThan(3);
    }
  });

  it('accepts object suppressions with a reason and gives no warning for them', () => {
    const { spec, warnings } = parse(
      minimal('checks:\n  overflow:\n    ignore:\n      - { pattern: ".t", reason: "wide table on purpose" }\n'),
    );
    expect(spec.frontmatter.checks.overflow?.ignore).toEqual([{ pattern: '.t', reason: 'wide table on purpose' }]);
    expect(warnings).toEqual([]);
  });

  it('requires url for a dynamic route', () => {
    const err = failure('---\nroute: /products/[id]\npurpose: p\n---\n');
    expect(err.message).toContain('url');
    expect(err.line).toBe(2);
    expect(() => parse('---\nroute: /products/[id]\nurl: /products/1\npurpose: p\n---\n')).not.toThrow();
  });

  it('reports a missing required key', () => {
    expect(failure('---\nroute: /x\n---\n').message).toContain('purpose');
  });

  it('rejects duplicate flow ids and bad flow ids', () => {
    const flows = (ids: string[]) =>
      minimal(`flows:\n${ids.map((id) => `  - id: ${id}\n    steps: [Click go]\n`).join('')}`);
    const err = failure(flows(['a', 'a']));
    expect(err.message).toContain('duplicate flow id');
    expect(err.line).toBe(7);
    expect(failure(flows(['Bad_Id'])).message).toContain('flow id');
  });

  it('defaults status to draft and the list keys to empty', () => {
    const { spec } = parse(minimal());
    expect(spec.frontmatter).toEqual({
      route: '/x',
      purpose: 'p',
      sources: [],
      flows: [],
      invariants: [],
      checks: {},
      status: 'draft',
    });
  });

  it('handles CRLF, a BOM and tab indentation', () => {
    const plain = parse(planText).spec;
    const crlf = parseSpec(planText.replace(/\n/g, '\r\n'), planFile, root).spec;
    const bom = parseSpec('\uFEFF' + planText, planFile, root).spec;
    expect(crlf.frontmatter).toEqual(plain.frontmatter);
    expect(crlf.lines).toEqual(plain.lines);
    expect(bom.frontmatter).toEqual(plain.frontmatter);
    expect(bom.lines).toEqual(plain.lines);
    const tabbed = failure('---\nroute: /x\npurpose: p\nflows:\n\t- id: a\n---\n');
    expect(tabbed.line).toBe(5);
    expect(tabbed).toBeInstanceOf(SpecError);
  });

  it('errors with a line for a missing or unclosed frontmatter', () => {
    expect(failure('route: /x\n').line).toBe(1);
    expect(failure('---\nroute: /x\npurpose: p\n').line).toBe(1);
  });

  it('errors for broken YAML with a line', () => {
    const err = failure('---\nroute: /x\npurpose: [unclosed\n---\n');
    expect(err.message).toContain('invalid YAML');
    expect(err.line).toBeGreaterThanOrEqual(3);
  });

  it('rejects a bad route, url and viewports', () => {
    expect(failure('---\nroute: x\npurpose: p\n---\n').message).toContain('route');
    expect(failure('---\nroute: /x\nurl: http://other.test/x\npurpose: p\n---\n').message).toContain('url');
    expect(failure(minimal('viewports: [100]\n')).message).toContain('viewports');
  });
});

describe('serializeSpec', () => {
  it('round-trips through parseSpec', () => {
    const { spec } = parseSpec(planText, planFile, root);
    const text = serializeSpec(spec.frontmatter, spec.body);
    const again = parseSpec(text, planFile, root).spec;
    expect(again.frontmatter).toEqual(spec.frontmatter);
    expect(again.body.trim()).toBe(spec.body.trim());
  });

  it('round-trips suppressions with a reason and a minimal spec', () => {
    const { spec } = parse(
      minimal('checks:\n  console:\n    ignore:\n      - { pattern: "/Resize/", reason: "browser noise" }\n'),
    );
    expect(parse(serializeSpec(spec.frontmatter, '')).spec.frontmatter).toEqual(spec.frontmatter);
    const bare = parse(minimal()).spec;
    expect(parse(serializeSpec(bare.frontmatter, 'notes')).spec.frontmatter).toEqual(bare.frontmatter);
  });

  describe('url and route stay on the base origin (R3)', () => {
    it.each([
      ['url', '//evil.example/x', 'url: //evil.example/x'],
      ['url', 'back\\slash', 'url: "/a\\\\b"'],
      ['url', 'control char', 'url: "/a\\x01b"'],
      ['route', '//evil.example', 'route: //evil.example'],
    ])('rejects a %s with %s and names the line', (key, _what, line) => {
      const text = key === 'url' ? `---\nroute: /x\n${line}\npurpose: p\n---\n` : `---\n${line}\npurpose: p\n---\n`;
      const err = failure(text);
      expect(err.line).toBe(key === 'url' ? 3 : 2);
      expect(err.message).toMatch(/must not|start with/);
    });
    it('accepts an ordinary path with a query (positive control)', () => {
      expect(parse('---\nroute: /x\nurl: /x?a=1&b=2\npurpose: p\n---\n').spec.frontmatter.url).toBe('/x?a=1&b=2');
    });
  });
});

describe('redirectsTo (D571)', () => {
  it.each([
    ['a path', 'redirectsTo: /home\n', '/home'],
    ['a route pattern', 'redirectsTo: /orders/[id]\n', '/orders/[id]'],
    ['one target per sign-in', 'redirectsTo:\n  admin: /admin/home\n  none: /welcome\n', { admin: '/admin/home', none: '/welcome' }],
  ])('takes %s and keeps it through serializeSpec', (_what, line, expected) => {
    const { spec } = parse(minimal(line));

    expect(spec.frontmatter.redirectsTo).toEqual(expected);
    expect(parse(serializeSpec(spec.frontmatter, '')).spec.frontmatter.redirectsTo).toEqual(expected);
  });

  it('is written after auth and before viewports, and a spec without it gains no key', () => {
    const { spec } = parse(minimal('viewports: [800]\nredirectsTo: /home\nauth: admin\n'));

    expect(serializeSpec(spec.frontmatter, '')).toContain('auth: admin\nredirectsTo: /home\nviewports:\n  - 800\n');
    expect(serializeSpec(parse(minimal()).spec.frontmatter, '')).not.toContain('redirectsTo');
  });

  it.each([
    ['a path with no leading slash', 'redirectsTo: home\n', 'start with "/"'],
    ['an address of another host', 'redirectsTo: //evil.example/x\n', 'must not start with "//"'],
    ['a path with a query', 'redirectsTo: /home?tab=1\n', 'must not hold a query'],
    ['a map with no sign-in', 'redirectsTo: {}\n', 'a map needs at least one sign-in'],
    ['a map with a bad target', 'redirectsTo:\n  admin: home\n', 'redirectsTo.admin'],
    ['a list', 'redirectsTo: [/home]\n', 'a path, a route pattern, or a map'],
    ['a number', 'redirectsTo: 5\n', 'a path, a route pattern, or a map'],
  ])('refuses %s at the line of the key', (_what, line, words) => {
    const err = failure(minimal(line));

    expect(err.message).toContain(words);
    expect(err.line).toBeGreaterThanOrEqual(4);
  });
});
