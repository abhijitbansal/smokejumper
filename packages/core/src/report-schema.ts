import { z } from 'zod';
import { APP_VERSION_PATTERN } from '@smokejumper/spec';
import { storedAnomalySchema } from './analysis-schema';
import { APP_VERSION_SOURCES } from './app-version';
import { REVIEW_KINDS, storedReviewCoverageSchema, storedReviewFindingSchema, storedReviewJudgmentSchema } from './review-schema';
import { GIT_FILE_STATUS, MAX_ASKED_FLOWS, MAX_ASKED_IGNORES, MAX_ASKED_INVARIANTS, MAX_ASKED_SPECS, MAX_ASKED_STEPS, MAX_CONFIG_ENV, MAX_CONFIG_FLAGS, MAX_CONFIG_SETTINGS, MAX_EXCLUDED_PATHS, MAX_EXCLUDED_PATTERNS, MAX_GIT_FILES, MAX_RUN_SCREENS, MAX_SETTING_ITEMS } from './run-record';
import { GIT_REASONS, type Report } from './types';

/**
 * What a run read of git (D346). The commit is a hash and nothing else, so no reader of a `report.json` on disk can be
 * handed one with a backtick or markup in it; the branch is free text (a ref name may hold almost any character), which
 * every surface escapes.
 */
const runGit = z.object({
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  branch: z.string().nullable(),
  dirty: z.boolean().nullable(),
  changedFiles: z.number().int().min(0).nullable(),
  // the git-lfs files that read modified in the work tree and were not compared (D346 (6)); absent when there are none
  notCompared: z.number().int().min(1).optional(),
  // the first uncommitted files and how many more there were (v0.4). The bounds are on the lists only: `buildReport` cuts both before
  // it parses, and redacts a path before it cuts it, so a path made longer by redaction cannot refuse the report
  files: z.array(z.object({ status: z.string().regex(GIT_FILE_STATUS), path: z.string() })).max(MAX_GIT_FILES).optional(),
  moreFiles: z.number().int().min(1).optional(),
});

const runConfig = z.object({
  file: z.string().nullable(),
  settings: z.array(z.object({ key: z.string(), value: z.string(), state: z.enum(['default', 'changed', 'set']), default: z.string().optional(), items: z.array(z.string()).max(MAX_SETTING_ITEMS).optional(), moreItems: z.number().int().min(1).optional() })).max(MAX_CONFIG_SETTINGS),
  flags: z.array(z.object({ name: z.string(), value: z.string() })).max(MAX_CONFIG_FLAGS),
  env: z.array(z.string()).max(MAX_CONFIG_ENV),
});
const runLooked = z.object({ checks: z.array(z.string()), rulesOff: z.array(z.string()) });
const askedSpec = z.object({
  id: z.string(),
  route: z.string(),
  run: z.enum(['yes', 'not-chosen', 'excluded']),
  status: z.enum(['draft', 'approved']),
  viewports: z.array(z.number()).max(MAX_RUN_SCREENS).optional(),
  flows: z.array(z.object({ id: z.string(), steps: z.array(z.string()).max(MAX_ASKED_STEPS), expect: z.string().optional() })).max(MAX_ASKED_FLOWS),
  invariants: z.array(z.string()).max(MAX_ASKED_INVARIANTS),
  ignores: z.array(z.object({ check: z.string(), pattern: z.string(), reason: z.string().optional() })).max(MAX_ASKED_IGNORES),
  budgets: z.object({ lcpMs: z.number().optional(), cls: z.number().optional(), transferKb: z.number().optional(), requests: z.number().optional() }).optional(),
  url: z.string().optional(),
  auth: z.string().optional(),
  crossOrigin: z.literal(true).optional(),
  digest: z.string(),
  cut: z.literal(true).optional(),
});
const runAsked = z.object({ specs: z.array(askedSpec).max(MAX_ASKED_SPECS), more: z.number().int().min(0) });
const runScreen = z.object({ name: z.string(), width: z.number().int().min(1), height: z.number().int().min(1) });
const runExcluded = z.object({
  patterns: z.array(z.string()).max(MAX_EXCLUDED_PATTERNS),
  paths: z.array(z.string()).max(MAX_EXCLUDED_PATHS),
  more: z.number().int().min(0),
  patternCount: z.number().int().min(0).optional(),
});

const severity = z.enum(['critical', 'high', 'medium', 'low', 'info']);
const source = z.enum([
  'overflow',
  'duplicate-requests',
  'console',
  'failed-requests',
  'a11y',
  'broken-links',
  'vitals',
  'perf',
  'security',
  'flow',
  'page',
]);
const suppression = z.object({ pattern: z.string(), reason: z.string().optional() });
const requestRef = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number().optional(),
  resourceType: z.string().optional(),
  failure: z.string().optional(),
});
const evidence = z.object({
  screenshot: z.string().optional(),
  trace: z.string().optional(),
  requestLog: z.string().optional(),
  specFile: z.string().optional(),
  specLine: z.number().optional(),
  pictures: z.array(z.object({ path: z.string(), viewport: z.number(), box: z.boolean(), edge: z.number().optional() })).max(8).optional(),
});
const details = z.record(z.string(), z.unknown());
const exitCode = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const finding = z.object({
  id: z.string(),
  fingerprint: z.string(),
  groupKey: z.string().optional(),
  source,
  severity,
  status: z.enum(['new', 'baseline', 'suppressed']),
  gating: z.boolean(),
  route: z.string(),
  url: z.string(),
  urls: z.array(z.string()).max(20).optional(),
  viewports: z.array(z.number()),
  message: z.string(),
  selector: z.string().optional(),
  request: requestRef.optional(),
  evidence,
  suppression: suppression.extend({ by: z.enum(['config', 'file']).optional() }).optional(),
  details: details.optional(),
});

const score = z.number().nullable();
const lighthouseSummary = z.object({
  formFactor: z.enum(['mobile', 'desktop']),
  scores: z.object({ performance: score, accessibility: score, bestPractices: score, seo: score }),
  opportunities: z.array(z.object({ id: z.string(), title: z.string(), savingsMs: z.number() })),
  report: z.string(),
});

const pageResult = z.object({
  route: z.string(),
  url: z.string(),
  viewport: z.number(),
  specId: z.string().optional(),
  kind: z.enum(['page', 'flows']),
  status: z.number().nullable(),
  durationMs: z.number(),
  metrics: z.record(z.string(), z.number().nullable()),
  screenshot: z.string().optional(),
  screenshotFull: z.string().optional(),
  snapshot: z.string().optional(),
  trace: z.string().optional(),
  requestLog: z.string().optional(),
  lighthouse: lighthouseSummary.optional(),
  skipped: z.literal('time').optional(),
  skippedPaths: z.array(z.string()).optional(),
  incomplete: z.array(z.string()).optional(),
  unfinished: z.array(z.string()).optional(),
  capped: z.array(z.string()).optional(),
});

const stepResult = z.object({
  index: z.number(),
  text: z.string(),
  status: z.enum(['passed', 'healed', 'failed', 'skipped-budget', 'skipped-no-model']),
  resolvedBy: z.enum(['cache', 'rules', 'model']).optional(),
  error: z.string().optional(),
});
const flowResult = z.object({
  specId: z.string(),
  route: z.string(),
  flowId: z.string(),
  viewport: z.number(),
  status: z.enum(['passed', 'healed', 'failed', 'skipped-budget', 'skipped-no-model', 'error']),
  attempts: z.number(),
  flaky: z.boolean().optional(),
  steps: z.array(stepResult),
  expect: z
    .object({
      text: z.string(),
      status: z.enum(['passed', 'failed', 'skipped-budget', 'skipped-no-model']),
      proposed: z.unknown().optional(),
      error: z.string().optional(),
    })
    .optional(),
  modelCalls: z.number(),
  durationMs: z.number(),
  error: z.string().optional(),
});
const judgment = z.object({
  specId: z.string(),
  route: z.string(),
  invariant: z.string(),
  verdict: z.enum(['pass', 'fail', 'unsure', 'skipped-budget']),
  reason: z.string(),
  evidence,
});
const judgeInput = z.object({
  specId: z.string(),
  route: z.string(),
  url: z.string(),
  viewport: z.number(),
  screenshot: z.string(),
  snapshot: z.string(),
  reason: z.enum(['no model', 'budget', 'call failed', 'no verdict']),
});
const impact = z.object({
  affected: z.array(z.string()),
  reason: z.record(z.string(), z.array(z.string())),
  escalated: z.boolean(),
  escalations: z.array(
    z.object({
      file: z.string(),
      rule: z.enum(['global', 'unmapped', 'deleted', 'git-error', 'tsconfig-unreadable', 'basepath-unknown']),
      detail: z.string(),
    }),
  ),
  changedFiles: z.array(z.object({ path: z.string(), status: z.enum(['A', 'M', 'D']) })),
  ignoredFiles: z.array(z.string()),
  newRoutes: z.array(z.string()),
  warnings: z.array(z.string()),
});

export const ReportSchema = z.object({
  schemaVersion: z.literal(1),
  tool: z.object({ name: z.literal('smokejumper'), version: z.string() }),
  run: z.object({
    id: z.string(),
    runName: z.string().nullable().optional(),
    mode: z.enum(['crawl', 'run']),
    command: z.enum(['run', 'crawl', 'baseline']).optional(),
    startedAt: z.string(),
    durationMs: z.number(),
    baseURL: z.string(),
    devServer: z.boolean(),
    changed: z.object({ base: z.string() }).optional(),
    judge: z.enum(['off', 'advisory']),
    safety: z.object({ skippedPaths: z.array(z.string()).max(50), more: z.number().int().min(0) }).optional(),
    crawlAuth: z.string().optional(),
    httpAccess: z.literal(true).optional(),
    signedIn: z.boolean().optional(),
    crawl:z.object({ maxPages: z.number().int().min(1), moreFound: z.number().int().min(0) }).optional(),
    git: runGit.nullable().optional(),
    gitReason: z.enum(GIT_REASONS).optional(),
    app: z.object({ version: z.string().regex(APP_VERSION_PATTERN), source: z.enum(APP_VERSION_SOURCES) }).optional(),
    config: runConfig.optional(),
    looked: runLooked.optional(),
    asked: runAsked.optional(),
    screens: z.array(runScreen).max(MAX_RUN_SCREENS).optional(),
    excluded: runExcluded.optional(),
    anonymous: z.literal(true).optional(),
  }),
  summary: z.object({
    exitCode,
    pages: z.number(),
    findings: z.number(),
    gating: z.number(),
    new: z.number(),
    baseline: z.number(),
    suppressed: z.number(),
    flows: z.object({
      passed: z.number(),
      healed: z.number(),
      failed: z.number(),
      skipped: z.number(),
      flaky: z.number().optional(),
      needModel: z.number().optional(),
    }),
    judgments: z.object({ pass: z.number(), fail: z.number(), unsure: z.number(), skipped: z.number() }),
    modelCalls: z.number(),
    costUsd: z.number(),
    budgetExhausted: z.boolean(),
  }),
  pages: z.array(pageResult),
  findings: z.array(finding),
  flows: z.array(flowResult),
  judgments: z.array(judgment),
  judgeInputs: z.array(judgeInput).optional(),
  impact: impact.optional(),
  newRoutes: z.array(z.string()),
  drafts: z.array(z.object({ route: z.string(), file: z.string(), drafted: z.enum(['model', 'skeleton']) })).optional(),
  warnings: z.array(z.string()),
  review: z
    .object({
      reviewer: z.object({ model: z.string().optional(), harness: z.string().optional() }),
      ingestedAt: z.string(),
      kind: z.enum(REVIEW_KINDS).optional(),
      findings: z.array(storedReviewFindingSchema),
      coverage: storedReviewCoverageSchema.optional(),
      judgments: z.array(storedReviewJudgmentSchema).optional(),
    })
    .optional(),
  reviewStatus: z.object({ state: z.literal('not-run'), reason: z.enum(['unattended', 'declined']), recordedAt: z.string() }).optional(),
  analysis: z
    .object({
      reviewer: z.object({ model: z.string().optional(), harness: z.string().optional() }),
      ingestedAt: z.string(),
      compare: z.string().nullable(),
      anomalies: z.array(storedAnomalySchema),
    })
    .optional(),
  analysisStats: z
    .object({
      computedAt: z.string(),
      passes: z.number().int().nonnegative(),
      flags: z.number().int().nonnegative(),
      items: z.array(z.object({ id: z.string(), kind: z.string(), route: z.string(), viewport: z.number(), endpoint: z.string().optional(), message: z.string() })).optional(),
      comparedWith: z.string().optional(),
      compareNote: z.string().optional(),
    })
    .optional(),
}) satisfies z.ZodType<Report>;
