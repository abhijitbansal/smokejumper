import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import {
  appendSpecEntries,
  parseSpec,
  parseSpecsYaml,
  routeMatches,
  serializeSpec,
  SPEC_ID_PATTERN,
  type SpecFrontmatter,
  specEntry,
  specIdForRoute,
  type Suppression,
} from '../src/index';

const word = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const text = fc.string({ minLength: 1, maxLength: 24 });
const withReason = (pattern: fc.Arbitrary<string>): fc.Arbitrary<Suppression> =>
  fc.record({ pattern, reason: text }, { requiredKeys: ['pattern'] });

const flowArb = fc
  .uniqueArray(word, { minLength: 0, maxLength: 3 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({ id: fc.constant(id), steps: fc.array(text, { minLength: 1, maxLength: 4 }), expect: text }, { requiredKeys: ['id', 'steps'] }),
      ),
    ),
  );

const checksArb = fc.record(
  {
    overflow: fc.record({ ignore: fc.array(withReason(word.map((w) => `.c-${w}`)), { maxLength: 2 }) }),
    'duplicate-requests': fc.record({ allow: fc.array(withReason(word.map((w) => `GET /api/${w}`)), { maxLength: 2 }) }),
    console: fc.record({ ignore: fc.array(withReason(word.map((w) => `msg ${w}`)), { maxLength: 2 }) }),
    'failed-requests': fc.record({ allow: fc.array(withReason(word.map((w) => `GET /api/${w} 401`)), { maxLength: 2 }) }),
    a11y: fc.record({ ignore: fc.array(withReason(word.map((w) => `label .f-${w}`)), { maxLength: 2 }) }),
    'broken-links': fc.record({ ignore: fc.array(withReason(word.map((w) => `/${w}/*`)), { maxLength: 2 }) }),
    perf: fc.record({ ignore: fc.array(withReason(word.map((w) => `large-js /${w}/*`)), { maxLength: 2 }) }),
    security: fc.record({ ignore: fc.array(withReason(word.map((w) => `cookie-flags ${w}`)), { maxLength: 2 }) }),
  },
  { requiredKeys: [] },
);

/** At least one key: an empty `budgets: {}` is accepted but a YAML entry leaves it out, so it does not round-trip there. */
const budgetsArb = fc
  .record(
    {
      lcpMs: fc.integer({ min: 1, max: 60_000 }),
      cls: fc.constantFrom(0, 0.05, 0.1, 0.25),
      transferKb: fc.integer({ min: 1, max: 20_000 }),
      requests: fc.integer({ min: 1, max: 500 }),
    },
    { requiredKeys: [] },
  )
  .filter((b) => Object.keys(b).length > 0);

/** A tag by TAG_PATTERN: a letter or digit, then up to 31 of letters, digits and "-". The list has at least one tag: an empty `tags` is left out of a YAML entry, so it does not round-trip there. */
const tagArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,31}$/);
/** A real calendar date in 2000 to 2099, as `YYYY-MM-DD`, built from a day count so the month lengths are right. */
const dateArb = fc
  .integer({ min: Date.UTC(2000, 0, 1) / 86_400_000, max: Date.UTC(2099, 11, 31) / 86_400_000 })
  .map((days) => new Date(days * 86_400_000).toISOString().slice(0, 10));
const reviewedArb = fc.record(
  { at: dateArb, model: fc.string({ minLength: 1, maxLength: 30 }), harness: fc.string({ minLength: 1, maxLength: 30 }) },
  { requiredKeys: ['at'] },
);

const frontmatterArb: fc.Arbitrary<SpecFrontmatter> = fc.record(
  {
    route: fc.array(word, { minLength: 0, maxLength: 3 }).map((segs) => `/${segs.join('/')}`),
    url: word.map((w) => `/${w}?x=1`),
    purpose: text,
    summary: fc.string({ minLength: 1, maxLength: 60 }),
    criticality: fc.constantFrom('high' as const, 'normal' as const, 'low' as const),
    tags: fc.uniqueArray(tagArb, { minLength: 1, maxLength: 10 }),
    reviewed: reviewedArb,
    auth: word,
    viewports: fc.array(fc.integer({ min: 200, max: 4000 }), { minLength: 1, maxLength: 3 }),
    sources: fc.array(text, { maxLength: 3 }),
    flows: flowArb,
    invariants: fc.array(text, { maxLength: 3 }),
    checks: checksArb,
    budgets: budgetsArb,
    status: fc.constantFrom('draft' as const, 'approved' as const),
  },
  { requiredKeys: ['route', 'purpose', 'sources', 'flows', 'invariants', 'checks', 'status'] },
) as fc.Arbitrary<SpecFrontmatter>;

describe('spec properties', () => {
  test.prop([frontmatterArb, fc.string({ maxLength: 40 })], { numRuns: 200 })(
    'parseSpec(serializeSpec(frontmatter, body)) gives back the frontmatter and the trimmed body',
    (frontmatter, body) => {
      const parsed = parseSpec(serializeSpec(frontmatter, body), '/r/x.md', '/r').spec;
      expect(parsed.frontmatter).toEqual(frontmatter);
      expect(parsed.body.trim()).toBe(body.trim());
    },
  );

  test.prop([frontmatterArb, fc.string({ maxLength: 40 })], { numRuns: 200 })(
    'parseSpecsYaml(appendSpecEntries(specEntry(frontmatter, notes))) gives back the frontmatter and the notes',
    (frontmatter, notes) => {
      const file = '/r/specs.yaml';
      const parsed = parseSpecsYaml(appendSpecEntries('', [{ id: 'x', entry: specEntry(frontmatter, notes) }], file), file, '/r');
      expect(parsed.errors).toEqual([]);
      expect(parsed.specs[0]?.frontmatter).toEqual(frontmatter);
      expect(parsed.specs[0]?.body).toBe(notes);
    },
  );

  test.prop([fc.string({ maxLength: 30 }), fc.uniqueArray(word, { maxLength: 4 })], { numRuns: 300 })(
    'specIdForRoute always matches SPEC_ID_PATTERN and is never taken',
    (route, taken) => {
      const id = specIdForRoute(route, new Set(taken));
      expect(id).toMatch(SPEC_ID_PATTERN);
      expect(taken).not.toContain(id);
    },
  );

  const routeAndPath = fc
    .array(
      fc.oneof(
        word.map((w) => ({ seg: w, path: [w] })),
        word.map((w) => ({ seg: `[${w}]`, path: [w] })),
      ),
      { maxLength: 4 },
    )
    .chain((segs) =>
      fc.oneof(
        fc.constant({ segs, tail: null as null | { seg: string; path: string[] } }),
        fc.array(word, { minLength: 1, maxLength: 3 }).map((p) => ({ segs, tail: { seg: '[...rest]', path: p } })),
        fc.array(word, { minLength: 0, maxLength: 3 }).map((p) => ({ segs, tail: { seg: '[[...rest]]', path: p } })),
      ),
    )
    .map(({ segs, tail }) => {
      const all = tail ? [...segs, tail] : segs;
      return {
        route: `/${all.map((s) => s.seg).join('/')}`,
        path: `/${all.flatMap((s) => s.path).join('/')}`,
        catchAll: tail !== null,
      };
    });

  test.prop([routeAndPath], { numRuns: 300 })('routeMatches accepts any concrete path built from the route', ({ route, path }) => {
    expect(routeMatches(route, path)).toBe(true);
  });

  test.prop([routeAndPath, word], { numRuns: 300 })('routeMatches rejects one more segment on a route without a catch-all', ({ route, path, catchAll }, extra) => {
    fc.pre(!catchAll);
    expect(routeMatches(route, `${path === '/' ? '' : path}/${extra}`)).toBe(false);
  });
});
