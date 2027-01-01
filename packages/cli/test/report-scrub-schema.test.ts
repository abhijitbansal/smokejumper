// What the masking of known secrets keeps follows from the report schema (D427): every word the schema takes from a closed set, and
// every string it marks as a name (an id, a route, a digest, a check or rule name, a file of the run folder). The rest is free text
// and is masked. The closed words are read from the schema here, with a walk of the test's own.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { APP_VERSION_SOURCES, buildReport, fingerprint, GIT_REASONS, ReportSchema, type Report, type ReportMeta } from '@smokejumper/core';
import { flowOf, meta, outcome, pageOf, raw, spec } from '../../core/test/report-builder-helpers';
import { scrubberFor } from '../src/provenance/known-secrets';
import { scrubFound } from '../src/report-scrub';

const MIN_LENGTH = 8;

function unwrapped(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodOptional || schema instanceof z.ZodNullable ? unwrapped(schema.unwrap() as z.ZodType) : schema;
}

/** The schemas one step under `schema`, each under the key that leads to it (`[]` for an item of a list). */
function childrenOf(schema: z.ZodType): Array<[string, z.ZodType]> {
  if (schema instanceof z.ZodObject) return Object.entries(schema.shape as Record<string, z.ZodType>);
  if (schema instanceof z.ZodArray) return [['[]', schema.element as z.ZodType]];
  if (schema instanceof z.ZodRecord) return [['{}', schema.valueType as z.ZodType]];
  if (schema instanceof z.ZodUnion) return (schema.options as z.ZodType[]).map((option) => ['|', option]);
  return [];
}

function closedOf(schema: z.ZodType): unknown[] {
  if (schema instanceof z.ZodEnum) return schema.options;
  return schema instanceof z.ZodLiteral ? [...schema.values] : [];
}

const closedWords = (schema: z.ZodType): string[] => {
  const at = unwrapped(schema);
  const own = closedOf(at).filter((v): v is string => typeof v === 'string' && v.length >= MIN_LENGTH);
  return [...own, ...childrenOf(at).flatMap(([, child]) => closedWords(child))];
};

/** Every value of `value` that stands where the schema holds it to a closed set, with its path. */
function closedSlots(schema: z.ZodType, value: unknown, path = ''): Array<[string, unknown]> {
  const at = unwrapped(schema);
  if (value === undefined || value === null) return [];
  if (closedOf(at).length > 0) return [[path, value]];
  if (Array.isArray(value)) return at instanceof z.ZodArray ? value.flatMap((item, i) => closedSlots(at.element as z.ZodType, item, `${path}[${i}]`)) : [];
  if (typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => {
    const child = at instanceof z.ZodObject ? (at.shape as Record<string, z.ZodType>)[key] : at instanceof z.ZodRecord ? (at.valueType as z.ZodType) : undefined;
    return child === undefined ? [] : closedSlots(child, item, `${path}.${key}`);
  });
}

const CHECKS = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links', 'vitals', 'perf', 'security', 'page-basics', 'outside-links', 'keyboard', 'flow', 'page'] as const;
const FLOW_STATUSES = ['passed', 'healed', 'failed', 'skipped-budget', 'skipped-no-model', 'error'] as const;
const RULES = ['global', 'unmapped', 'deleted', 'git-error', 'tsconfig-unreadable', 'basepath-unknown'] as const;
const INPUT_REASONS = ['no model', 'budget', 'call failed', 'no verdict'] as const;

/** `word` when it is one of `options`, else the first: a field that holds one value only holds the word under test. */
const pick = <T extends string>(word: string, options: readonly T[]): T => (options as readonly string[]).includes(word) ? (word as T) : (options[0] as T);

/** A run that holds every closed word `buildReport` can write. */
function fullRun(word: string): { build: (mask?: (report: Report) => Report) => Report } {
  const findings = CHECKS.map((checkId, i) => raw({ checkId, target: `t${i}`, severity: i === 0 ? 'critical' : 'high', ...(i === 1 ? { suppressedBy: { pattern: 'p' } } : {}) }));
  const out = outcome(findings, {
    pages: [pageOf({ specId: 'a' }), pageOf({ kind: 'flows', skipped: 'time' })],
    flows: FLOW_STATUSES.map((status) => flowOf({ status, steps: [{ index: 0, text: 's', status: status === 'error' ? 'failed' : status, resolvedBy: 'cache', ...(status === 'skipped-no-model' ? { cause: 'ambiguous' as const } : {}) }], expect: { text: 'e', status: status === 'skipped-budget' || status === 'skipped-no-model' ? status : 'passed' } })),
    judgments: [{ specId: 'a', route: '/a', invariant: 'i', verdict: 'skipped-budget', reason: 'r', evidence: {} }],
    judgeInputs: INPUT_REASONS.map((reason) => ({ specId: 'a', route: '/a', url: 'http://localhost:3100/a', viewport: 375, screenshot: 'screenshots/a.png', snapshot: 'snapshots/a.yml', reason })),
  });
  const asked = (['yes', 'not-chosen', 'excluded'] as const).map((run) => ({ id: `s-${run}`, route: '/a', run, status: 'approved' as const, flows: [], invariants: [], ignores: [], digest: 'd' }));
  const told: ReportMeta = {
    ...meta,
    judge: 'advisory',
    git: null,
    gitReason: pick(word, GIT_REASONS),
    app: { version: '1.2.3', source: pick(word, APP_VERSION_SOURCES) },
    asked: { specs: asked, more: 0 },
    ci: { ai: 'off', withheld: { why: pick(word, ['fork', 'dependabot'] as const), signIns: ['user'], specs: ['a'], more: 0 } },
    impact: { affected: [], reason: {}, escalated: true, escalations: RULES.map((rule) => ({ file: 'f.ts', rule, detail: 'd' })), changedFiles: [{ path: 'f.ts', status: 'M' }], ignoredFiles: [], newRoutes: [], warnings: [] },
    drafts: [{ route: '/n', file: 'drafts/n.md', drafted: 'skeleton' }],
  };
  const known = { version: 1 as const, createdAt: '2026-12-03T00:00:00.000Z', entries: [{ fingerprint: fingerprint('overflow', '/a', 't0'), source: 'overflow' as const, route: '/a', message: 'm' }] };
  return { build: (mask) => buildReport(out, told, { baseline: known, specs: [spec('a', 'approved')], ...(mask === undefined ? {} : { mask }) }) };
}

/** The blocks that `review` and `analyze` add to a report after it is built. */
const added = (word: string) => ({
  review: {
    reviewer: {},
    ingestedAt: '2026-12-03T00:00:00.000Z',
    kind: pick(word, ['pages', 'judge-only'] as const),
    findings: (['consistency', 'accessibility'] as const).map((category) => ({ route: '/a', category, severity: 'low', confidence: 'low', title: 't', detail: 'd', evidence: 'e' })),
    instructions: [{ id: 'c1', text: 't', result: 'unanswered' }],
  },
  reviewStatus: { state: 'not-run', reason: pick(word, ['unattended', 'declined'] as const), recordedAt: '2026-12-03T00:00:00.000Z' },
  analysis: {
    reviewer: {},
    ingestedAt: '2026-12-03T00:00:00.000Z',
    compare: null,
    anomalies: (['regression', 'n-plus-one', 'waterfall', 'over-fetch', 'purpose-mismatch', 'cache-miss'] as const).map((kind) => ({ route: '/a', kind, severity: 'low', confidence: 'low', title: 't', evidence: 'e', suggestion: 's', cites: [] })),
  },
  siteWide: (['hosting', 'shared-layout', 'third-party', 'unknown'] as const).map((owner, i) => ({
    groupKeys: ['k'], title: 't', source: 'security', severity: 'low', gating: false, pages: 1, findings: 1, routes: ['/a'], moreRoutes: 0,
    kind: i % 2 === 0 ? ('every-page' as const) : ('server' as const), owner,
  })),
});

const WORDS = [...new Set(closedWords(ReportSchema))].sort();
const builtWords = WORDS.filter((word) => closedSlots(ReportSchema, fullRun(word).build()).some(([, value]) => value === word));
const addedWords = WORDS.filter((word) => !builtWords.includes(word));

describe('a known secret that is a word the report schema takes from a closed set', () => {
  it('control: the schema has such words, and each stands in the built report or in a block added to it', () => {
    expect(builtWords).toContain('smokejumper');
    expect(builtWords).toContain('skeleton');
    const unmet = addedWords.filter((word) => !closedSlots(ReportSchema, added(word)).some(([, value]) => value === word));
    // `added(word)` is a part of a report: its slots are found under the schema of the whole
    expect(unmet).toEqual([]);
  });

  it.each(builtWords)('leaves every closed value of a built report when it is %j', (word) => {
    const run = fullRun(word);
    const plain = run.build();

    const masked = run.build((report) => scrubFound(report, scrubberFor([word])));

    expect(closedSlots(ReportSchema, masked)).toEqual(closedSlots(ReportSchema, plain));
    expect(masked.findings).toHaveLength(plain.findings.length);
  });

  it.each(addedWords)('leaves every closed value of the blocks added later when it is %j', (word) => {
    const report = { ...fullRun(word).build(), ...added(word) } as Report;

    const masked = scrubFound(report, scrubberFor([word]));

    expect(closedSlots(ReportSchema, masked)).toEqual(closedSlots(ReportSchema, report));
    expect(ReportSchema.safeParse(masked).success).toBe(true);
  });
});

const SECRET = 'hunter2-long-value';
const HOLDS = `x ${SECRET}`;

/** A report that holds the value in every string the schema leaves open, but the two that a pattern holds to a form. */
const everywhere = (): Report => ({
  schemaVersion: 1,
  tool: { name: 'smokejumper', version: HOLDS },
  run: {
    id: HOLDS, runName: HOLDS, mode: 'run', command: 'run', startedAt: HOLDS, durationMs: 1, baseURL: HOLDS, devServer: false,
    changed: { base: HOLDS }, judge: 'advisory', safety: { skippedPaths: [HOLDS], more: 0 }, crawlAuth: HOLDS,
    git: { commit: 'a'.repeat(40), branch: HOLDS, dirty: true, changedFiles: 1, files: [{ status: ' M', path: HOLDS }] },
    config: { file: HOLDS, settings: [{ key: HOLDS, value: HOLDS, state: 'changed', default: HOLDS, items: [HOLDS] }], flags: [{ name: HOLDS, value: HOLDS }], env: [HOLDS] },
    looked: { checks: [HOLDS], rulesOff: [HOLDS] },
    asked: { specs: [{ id: HOLDS, route: HOLDS, run: 'yes', status: 'draft', flows: [{ id: HOLDS, steps: [HOLDS], expect: HOLDS }], invariants: [HOLDS], ignores: [{ check: HOLDS, pattern: HOLDS, reason: HOLDS }], url: HOLDS, auth: HOLDS, digest: HOLDS }], more: 0 },
    screens: [{ name: HOLDS, width: 375, height: 700 }],
    excluded: { patterns: [HOLDS], paths: [HOLDS], more: 0 },
  },
  summary: { exitCode: 1, pages: 1, findings: 1, gating: 1, new: 1, baseline: 0, suppressed: 0, flows: { passed: 0, healed: 0, failed: 1, skipped: 0 }, judgments: { pass: 0, fail: 1, unsure: 0, skipped: 0 }, modelCalls: 0, costUsd: 0, budgetExhausted: false },
  pages: [{ route: HOLDS, url: HOLDS, viewport: 375, specId: HOLDS, kind: 'page', status: 200, durationMs: 1, metrics: {}, endedOn: HOLDS, screenshot: HOLDS, screenshotFull: HOLDS, snapshot: HOLDS, trace: HOLDS, requestLog: HOLDS, lighthouse: { formFactor: 'mobile', scores: { performance: 1, accessibility: 1, bestPractices: 1, seo: 1 }, opportunities: [{ id: HOLDS, title: HOLDS, savingsMs: 1 }], report: HOLDS }, skippedPaths: [HOLDS], incomplete: [HOLDS], unfinished: [HOLDS], capped: [HOLDS] }],
  findings: [{ id: HOLDS, fingerprint: HOLDS, groupKey: HOLDS, source: 'a11y', severity: 'high', status: 'new', gating: true, route: HOLDS, url: HOLDS, urls: [HOLDS], viewports: [375], message: HOLDS, selector: HOLDS, request: { method: HOLDS, url: HOLDS, resourceType: HOLDS, failure: HOLDS }, evidence: { screenshot: HOLDS, trace: HOLDS, requestLog: HOLDS, specFile: HOLDS, pictures: [{ path: HOLDS, viewport: 375, box: true }] }, suppression: { pattern: HOLDS, reason: HOLDS }, details: { ruleId: HOLDS, flowId: HOLDS, html: HOLDS, subject: HOLDS, nested: [{ path: HOLDS, route: HOLDS, ruleId: HOLDS }] } }],
  flows: [{ specId: HOLDS, route: HOLDS, flowId: HOLDS, viewport: 375, status: 'failed', attempts: 1, steps: [{ index: 0, text: HOLDS, status: 'failed', error: HOLDS }], expect: { text: HOLDS, status: 'failed', proposed: [{ route: HOLDS }], error: HOLDS }, modelCalls: 0, durationMs: 1, error: HOLDS }],
  judgments: [{ specId: HOLDS, route: HOLDS, invariant: HOLDS, verdict: 'fail', reason: HOLDS, evidence: { screenshot: HOLDS } }],
  judgeInputs: [{ specId: HOLDS, route: HOLDS, url: HOLDS, viewport: 375, screenshot: HOLDS, snapshot: HOLDS, reason: 'no model' }],
  impact: { affected: [HOLDS], reason: { a: [HOLDS] }, escalated: true, escalations: [{ file: HOLDS, rule: 'unmapped', detail: HOLDS }], changedFiles: [{ path: HOLDS, status: 'M' }], ignoredFiles: [HOLDS], newRoutes: [HOLDS], warnings: [HOLDS] },
  newRoutes: [HOLDS],
  drafts: [{ route: HOLDS, file: HOLDS, drafted: 'model' }],
  warnings: [HOLDS],
});

/** The paths of `value` whose string still holds the secret. */
function holding(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return value.includes(SECRET) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((item) => holding(item, `${path}[]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => holding(item, path === '' ? key : `${path}.${key}`));
}

const NAMES = [
  'tool.version', 'run.id', 'run.runName', 'run.startedAt', 'run.safety.skippedPaths[]',
  'run.config.settings[].key', 'run.config.flags[].name', 'run.config.env[]', 'run.looked.checks[]', 'run.looked.rulesOff[]',
  'run.asked.specs[].id', 'run.asked.specs[].route', 'run.asked.specs[].flows[].id', 'run.asked.specs[].ignores[].check', 'run.asked.specs[].digest',
  'pages[].route', 'pages[].specId', 'pages[].screenshot', 'pages[].screenshotFull', 'pages[].snapshot', 'pages[].trace', 'pages[].requestLog',
  'pages[].lighthouse.opportunities[].id', 'pages[].lighthouse.report', 'pages[].skippedPaths[]', 'pages[].incomplete[]', 'pages[].unfinished[]', 'pages[].capped[]',
  'findings[].id', 'findings[].fingerprint', 'findings[].groupKey', 'findings[].route',
  'findings[].evidence.screenshot', 'findings[].evidence.trace', 'findings[].evidence.requestLog', 'findings[].evidence.specFile', 'findings[].evidence.pictures[].path',
  'findings[].details.ruleId', 'findings[].details.flowId',
  'flows[].specId', 'flows[].route', 'flows[].flowId',
  'judgments[].specId', 'judgments[].route', 'judgments[].evidence.screenshot',
  'judgeInputs[].specId', 'judgeInputs[].route', 'judgeInputs[].screenshot', 'judgeInputs[].snapshot',
  'impact.affected[]', 'impact.escalations[].file', 'impact.newRoutes[]',
  'newRoutes[]', 'drafts[].route', 'drafts[].file',
];

describe('a known secret in every open string of a report', () => {
  it('stays in the names, routes, digests and file names of the run, and in no other text', () => {
    const masked = scrubFound(everywhere(), scrubberFor([SECRET]));

    expect(holding(masked).sort()).toEqual([...NAMES].sort());
    expect(ReportSchema.safeParse(masked).success).toBe(true);
  });

  it('control: the judge\'s reason, which is free text, is masked beside the reason of a judge input, which is a closed word', () => {
    const masked = scrubFound(everywhere(), scrubberFor([SECRET]));

    expect(masked.judgments[0]?.reason).toBe('x REDACTED');
    expect(masked.judgeInputs?.[0]?.reason).toBe('no model');
  });
});
