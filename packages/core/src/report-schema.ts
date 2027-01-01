import { z } from 'zod';
import { APP_VERSION_PATTERN } from '@smokejumper/spec';
import { storedAnomalySchema } from './analysis-schema';
import { APP_VERSION_SOURCES } from './app-version';
import { storedReviewIdeaSchema, storedReviewInstructionSchema } from './review-own-schema';
import { REVIEW_KINDS, storedReviewCoverageSchema, storedReviewFindingSchema, storedReviewJudgmentSchema, storedReviewKnownSchema, storedReviewPageAnswerSchema, storedReviewStoredAnswerSchema, storedReviewSummarySchema, storedReviewVisualAnswerSchema } from './review-schema';
import { GIT_FILE_STATUS, MAX_ASKED_FLOWS, MAX_ASKED_IGNORES, MAX_ASKED_INVARIANTS, MAX_ASKED_SPECS, MAX_ASKED_STEPS, MAX_CONFIG_ENV, MAX_CONFIG_FLAGS, MAX_CONFIG_SETTINGS, MAX_EXCLUDED_PATHS, MAX_EXCLUDED_PATTERNS, MAX_GIT_FILES, MAX_RUN_SCREENS, MAX_SETTING_ITEMS } from './run-record';
import { GIT_REASONS, type Report } from './types';

/**
 * A string that names, identifies or links something: an id, a route or a path of the app, a digest, the name of a check or a
 * rule, a file of the run folder, or a word of the tool's own. The masking of known secrets keeps these, as it keeps every
 * `enum` and `literal` of this schema (D427); every other string is free text and is masked, so a new field is masked unless
 * it says here that it is a name. It checks what `z.string()` checks.
 */
export const reportName = z.string();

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
  settings: z.array(z.object({ key: reportName, value: z.string(), state: z.enum(['default', 'changed', 'set']), default: z.string().optional(), items: z.array(z.string()).max(MAX_SETTING_ITEMS).optional(), moreItems: z.number().int().min(1).optional() })).max(MAX_CONFIG_SETTINGS),
  flags: z.array(z.object({ name: reportName, value: z.string() })).max(MAX_CONFIG_FLAGS),
  env: z.array(reportName).max(MAX_CONFIG_ENV),
});
const runLooked = z.object({ checks: z.array(reportName), rulesOff: z.array(reportName), off: z.array(reportName).optional(), unchecked: z.array(z.string()).optional(), uncheckedMore: z.number().int().min(1).optional() });
const askedSpec = z.object({
  id: reportName,
  route: reportName,
  run: z.enum(['yes', 'not-chosen', 'excluded']),
  status: z.enum(['draft', 'approved']),
  viewports: z.array(z.number()).max(MAX_RUN_SCREENS).optional(),
  colorSchemes: z.array(z.enum(['light', 'dark'])).max(2).optional(),
  flows: z.array(z.object({ id: reportName, steps: z.array(z.string()).max(MAX_ASKED_STEPS), expect: z.string().optional() })).max(MAX_ASKED_FLOWS),
  invariants: z.array(z.string()).max(MAX_ASKED_INVARIANTS),
  ignores: z.array(z.object({ check: reportName, pattern: z.string(), reason: z.string().optional() })).max(MAX_ASKED_IGNORES),
  budgets: z.object({ lcpMs: z.number().optional(), cls: z.number().optional(), transferKb: z.number().optional(), requests: z.number().optional() }).optional(),
  url: z.string().optional(),
  auth: z.string().optional(),
  crossOrigin: z.literal(true).optional(),
  digest: reportName,
  cut: z.literal(true).optional(),
});
const runAsked = z.object({ specs: z.array(askedSpec).max(MAX_ASKED_SPECS), more: z.number().int().min(0) });
const runScreen = z.object({ name: z.string(), width: z.number().int().min(1), height: z.number().int().min(1) });
const runExcluded = z.object({
  patterns: z.array(z.string()).max(MAX_EXCLUDED_PATTERNS),
  paths: z.array(z.string()).max(MAX_EXCLUDED_PATHS),
  more: z.number().int().min(0),
  patternCount: z.number().int().min(0).optional(),
  byQuery: z.number().int().min(1).optional(),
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
  'layout',
  'content',
  'page-basics',
  'outside-links',
  'keyboard',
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
  screenshot: reportName.optional(),
  trace: reportName.optional(),
  requestLog: reportName.optional(),
  specFile: reportName.optional(),
  specLine: z.number().optional(),
  pictures: z.array(z.object({ path: reportName, viewport: z.number(), box: z.boolean(), edge: z.number().optional() })).max(8).optional(),
});
/** A check's own data: it may hold any text of the page, so it is masked but for its `ruleId` and `flowId`, which are names. */
export const reportDetails = z.record(z.string(), z.unknown());
const exitCode = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const finding = z.object({
  id: reportName,
  fingerprint: reportName,
  groupKey: reportName.optional(),
  source,
  severity,
  status: z.enum(['new', 'baseline', 'suppressed']),
  gating: z.boolean(),
  route: reportName,
  url: z.string(),
  urls: z.array(z.string()).max(20).optional(),
  viewports: z.array(z.number()),
  colorSchemes: z.array(z.literal('dark')).length(1).optional(),
  message: z.string(),
  selector: z.string().optional(),
  request: requestRef.optional(),
  evidence,
  suppression: suppression.extend({ by: z.enum(['config', 'file']).optional() }).optional(),
  details: reportDetails.optional(),
});

const score = z.number().nullable();
const lighthouseSummary = z.object({
  formFactor: z.enum(['mobile', 'desktop']),
  scores: z.object({ performance: score, accessibility: score, bestPractices: score, seo: score }),
  opportunities: z.array(z.object({ id: reportName, title: z.string(), savingsMs: z.number() })),
  report: reportName,
});

const pageResult = z.object({
  route: reportName,
  url: z.string(),
  viewport: z.number(),
  specId: reportName.optional(),
  kind: z.enum(['page', 'flows']),
  status: z.number().nullable(),
  durationMs: z.number(),
  metrics: z.record(z.string(), z.number().nullable()),
  redirect: z.object({ to: reportName, expected: z.boolean() }).optional(),
  colorScheme: z.literal('dark').optional(),
  screenshot: reportName.optional(),
  endedOn: z.string().optional(),
  screenshotFull: reportName.optional(),
  screenshotParts: z.array(reportName).optional(),
  innerScroller: z.literal(true).optional(),
  slicesEnd: z.object({ at: z.number().int().positive(), of: z.number().int().positive() }).optional(),
  snapshot: reportName.optional(),
  trace: reportName.optional(),
  requestLog: reportName.optional(),
  lighthouse: lighthouseSummary.optional(),
  skipped: z.literal('time').optional(),
  skippedPaths: z.array(reportName).optional(),
  incomplete: z.array(reportName).optional(),
  unfinished: z.array(reportName).optional(),
  capped: z.array(reportName).optional(),
});

const stepResult = z.object({
  index: z.number(),
  text: z.string(),
  status: z.enum(['passed', 'healed', 'failed', 'skipped-budget', 'skipped-no-model']),
  resolvedBy: z.enum(['cache', 'rules', 'model']).optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
  cause: z.enum(['ambiguous']).optional(),
});
const flowResult = z.object({
  specId: reportName,
  route: reportName,
  flowId: reportName,
  viewport: z.number(),
  status: z.enum(['passed', 'healed', 'failed', 'skipped-budget', 'skipped-no-model', 'error']),
  attempts: z.number(),
  flaky: z.boolean().optional(),
  draft: z.literal(true).optional(),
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
  specId: reportName,
  route: reportName,
  invariant: z.string(),
  verdict: z.enum(['pass', 'fail', 'unsure', 'skipped-budget']),
  reason: z.string(),
  evidence,
  instruction: z.string().optional(),
});
const judgeInput = z.object({
  specId: reportName,
  route: reportName,
  url: z.string(),
  viewport: z.number(),
  screenshot: reportName,
  snapshot: reportName,
  reason: z.enum(['no model', 'budget', 'call failed', 'no verdict']),
  firstVisit: z.literal(true).optional(),
  narrow: z
    .object({ viewport: z.number(), screenshot: reportName, slices: z.object({ screenshots: z.array(reportName), shown: z.number().optional(), of: z.number().optional() }).optional() })
    .optional(),
});
const impact = z.object({
  affected: z.array(reportName),
  reason: z.record(z.string(), z.array(z.string())),
  escalated: z.boolean(),
  escalations: z.array(
    z.object({
      file: reportName,
      rule: z.enum(['global', 'unmapped', 'deleted', 'git-error', 'tsconfig-unreadable', 'basepath-unknown']),
      detail: z.string(),
    }),
  ),
  changedFiles: z.array(z.object({ path: z.string(), status: z.enum(['A', 'M', 'D']) })),
  ignoredFiles: z.array(z.string()),
  newRoutes: z.array(reportName),
  warnings: z.array(z.string()),
});

/** What GitHub kept a CI run from (0.10.0). */
const ciWithheld = z.object({ why: z.enum(['fork', 'dependabot']), signIns: z.array(reportName), specs: z.array(reportName).max(50), more: z.number().int().min(0) });

export const ReportSchema = z.object({
  schemaVersion: z.literal(1),
  tool: z.object({ name: z.literal('smokejumper'), version: reportName }),
  run: z.object({
    id: reportName,
    runName: reportName.nullable().optional(),
    mode: z.enum(['crawl', 'run']),
    command: z.enum(['run', 'crawl', 'baseline']).optional(),
    startedAt: reportName,
    durationMs: z.number(),
    baseURL: z.string(),
    devServer: z.boolean(),
    changed: z.object({ base: z.string() }).optional(),
    ci: z.object({ ai: z.enum(['off', 'on', 'no-key']), gate: z.literal(false).optional(), withheld: ciWithheld.optional() }).optional(),
    judge: z.enum(['off', 'advisory']),
    safety: z.object({ skippedPaths: z.array(reportName).max(50), more: z.number().int().min(0) }).optional(),
    crawlAuth: z.string().optional(),
    httpAccess: z.literal(true).optional(),
    signedIn: z.boolean().optional(),
    crawl:z.object({ maxPages: z.number().int().min(1), moreFound: z.number().int().min(0) }).optional(),
    startRoute: z.string().optional(),
    git: runGit.nullable().optional(),
    gitReason: z.enum(GIT_REASONS).optional(),
    app: z.object({ version: z.string().regex(APP_VERSION_PATTERN), source: z.enum(APP_VERSION_SOURCES) }).optional(),
    site: z.object({ title: z.string().optional(), tagline: z.string().optional(), icon: reportName.optional() }).optional(),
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
      ambiguous: z.number().optional(),
    }),
    judgments: z.object({ pass: z.number(), fail: z.number(), unsure: z.number(), skipped: z.number() }),
    modelCalls: z.number(),
    costUsd: z.number(),
    budgetExhausted: z.boolean(),
    draftFailures: z.object({ specs: z.number(), findings: z.number(), journeys: z.number() }).optional(),
    routesChecked: z.number().int().min(0).optional(),
    routesTried: z.number().int().min(0).optional(),
  }),
  pages: z.array(pageResult),
  findings: z.array(finding),
  siteWide: z
    .array(
      z.object({
        groupKeys: z.array(reportName),
        title: z.string(),
        source,
        severity,
        gating: z.boolean(),
        pages: z.number().int().min(1),
        findings: z.number().int().min(1),
        routes: z.array(reportName),
        moreRoutes: z.number().int().min(0),
        kind: z.enum(['every-page', 'server']),
        owner: z.enum(['hosting', 'shared-layout', 'third-party', 'unknown']),
      }),
    )
    .optional(),
  flows: z.array(flowResult),
  judgments: z.array(judgment),
  judgeInputs: z.array(judgeInput).optional(),
  impact: impact.optional(),
  newRoutes: z.array(reportName),
  drafts: z.array(z.object({ route: reportName, file: reportName, drafted: z.enum(['model', 'skeleton']) })).optional(),
  warnings: z.array(z.string()),
  review: z
    .object({
      reviewer: z.object({ model: z.string().optional(), harness: z.string().optional() }),
      ingestedAt: z.string(),
      kind: z.enum(REVIEW_KINDS).optional(),
      level: z.literal('economy').optional(),
      findings: z.array(storedReviewFindingSchema),
      coverage: storedReviewCoverageSchema.optional(),
      judgments: z.array(storedReviewJudgmentSchema).optional(),
      answers: z.array(storedReviewVisualAnswerSchema).optional(),
      pageAnswers: z.array(storedReviewPageAnswerSchema).optional(),
      known: z.array(storedReviewKnownSchema).optional(),
      storedAnswers: z.array(storedReviewStoredAnswerSchema).optional(),
      summary: z.array(storedReviewSummarySchema).optional(),
      instructions: z.array(storedReviewInstructionSchema).optional(),
      ideas: z.array(storedReviewIdeaSchema).optional(),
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
