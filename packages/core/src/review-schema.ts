import { z } from 'zod';
import { APP_VERSION_PATTERN, APP_VERSION_RULE } from '@smokejumper/spec';
import { findingInstructionProblems, ideaPageProblems, instructionResultProblems, reviewInstructionIdSchema, reviewOwnShape, type OwnProblem } from './review-own-schema';

/** What the answer of a review (the file `smokejumper review --ingest` reads) may hold: closed objects, bounded text (D233). */
export const REVIEW_CATEGORIES = ['wording', 'visual', 'layout', 'ux', 'content', 'consistency', 'accessibility', 'other'] as const;
export const REVIEW_LEVELS = ['high', 'medium', 'low'] as const;

export const MAX_REVIEW_FINDINGS = 200;
export const MAX_REVIEW_JUDGMENTS = 200;
export const MAX_REVIEW_REVIEWED = 500;
export const MAX_REVIEWED_VIEWPORTS = 10;
export const REVIEW_VERDICTS = ['pass', 'fail', 'unsure'] as const;
/** The questions of the visual pass, and the most answers to them: ten per page and width of a pack of 1000 routes. */
export const MAX_VISUAL_QUESTION = 10;
export const MAX_REVIEW_ANSWERS = 20_000;
/** Known findings of earlier runs that one answer may call gone. */
export const MAX_REVIEW_GONE = 500;
/** The most groups of `same`, and the most findings of all files that `same` and `leaveOut` may name. */
export const MAX_REVIEW_DECISIONS = 1000;

/** The most other pages one finding may name: more than any pack holds. */
export const MAX_REVIEW_ALSO_ON = 1000;

const reviewFindingShape = {
  route: z.string().min(1).max(500),
  /** Other routes of the run with the same fault, so that a fault of the page frame is one finding. The ingest fills it when it joins. */
  alsoOn: z.array(z.string().min(1).max(500)).max(MAX_REVIEW_ALSO_ON).optional(),
  /** The page of the route the finding was seen on: one of the URLs the pack offered for that route (checked in `validateReviewAnswer`). */
  url: z.string().min(1).max(2000).optional(),
  viewport: z.number().int().min(1).optional(),
  category: z.enum(REVIEW_CATEGORIES),
  severity: z.enum(REVIEW_LEVELS),
  confidence: z.enum(REVIEW_LEVELS),
  title: z.string().min(1).max(120),
  detail: z.string().min(1).max(1000),
  evidence: z.string().min(1).max(500),
  suggestion: z.string().max(500).optional(),
  /** What a visitor cannot do, misreads, misses or mistrusts because of it (D443). A finding of the visual pass needs one (`ReviewAnswerContext.visual`). */
  loss: z.string().min(1).max(500).optional(),
  /** The visible text of the one element it is about, copied from the page (D545): the tool looks for it and draws a box round it. */
  at: z.string().trim().min(1).max(200).optional(),
  /** The id of the user's instruction it rests on (D595), as the pack gave it. */
  instruction: reviewInstructionIdSchema.optional(),
};

/** A finding as the answer file writes it: closed, so a misspelt key is an error the writer can fix. */
export const reviewFindingSchema = z.object(reviewFindingShape).strict();

/** Where a finding is (D545), as the tool measured it and never as the answer says: a box in one picture of the run, both in px of that picture. */
export const storedReviewPlaceSchema = z.object({
  picture: z.string(),
  box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  size: z.object({ width: z.number(), height: z.number() }),
});

/**
 * A finding as `report.json` stores it: read like the rest of the report, so a key a newer writer added is dropped, not
 * an error, and with no length limit (the limits are for the answer being ingested; a hand-edited report or one from a
 * newer writer with longer limits must still parse, or `review` refuses the whole run). The enums stay: they are the
 * type of `Report['review']`.
 */
const storedReviewFindingShape = z.object({
  route: z.string(),
  alsoOn: z.array(z.string()).optional(),
  url: z.string().optional(),
  viewport: z.number().optional(),
  category: z.enum(REVIEW_CATEGORIES),
  severity: z.enum(REVIEW_LEVELS),
  confidence: z.enum(REVIEW_LEVELS),
  title: z.string(),
  detail: z.string(),
  evidence: z.string(),
  suggestion: z.string().optional(),
  loss: z.string().optional(),
  at: z.string().optional(),
  place: storedReviewPlaceSchema.optional(),
  instruction: z.string().optional(),
});

/** With `small`: one line for several findings that only look less tidy (D650), each of them whole. */
export const storedReviewFindingSchema = storedReviewFindingShape.extend({ small: z.array(storedReviewFindingShape).optional() });

/**
 * An agent's verdict on one invariant of a spec, as the answer writes it: closed, bounded text. `specId` and `index`
 * (the place in the spec's `invariants`) name the invariant; they are checked against the pack in `validateReviewAnswer`.
 */
export const reviewJudgmentSchema = z
  .object({
    specId: z.string().min(1).max(200),
    index: z.number().int().min(0),
    verdict: z.enum(REVIEW_VERDICTS),
    reason: z.string().min(1).max(500),
    evidence: z.string().min(1).max(500).optional(),
  })
  .strict();

/**
 * A judgment as `report.json` stores it under `review.judgments`: lenient like `storedReviewFindingSchema` (an unknown key is
 * dropped, no length limit), with the invariant's text and route filled in by the ingest. The verdict enum stays.
 */
export const storedReviewJudgmentSchema = z.object({
  specId: z.string(),
  route: z.string(),
  invariant: z.string(),
  verdict: z.enum(REVIEW_VERDICTS),
  reason: z.string(),
  evidence: z.string().optional(),
  instruction: z.string().optional(),
});

/**
 * Which question of the visual pass was answered for which page, and whether it found something (D443): closed. A pack asks
 * once per page, so it has no `viewport`; an answer to a pack of 0.5.0 has one. A reading aid: `found: false` has been written
 * where a problem was visible, so it is no proof that anything was looked at.
 */
export const reviewVisualAnswerSchema = z
  .object({
    route: z.string().min(1).max(500),
    viewport: z.number().int().min(1).optional(),
    question: z.number().int().min(1).max(MAX_VISUAL_QUESTION),
    found: z.boolean(),
  })
  .strict();

/** An answered question of one width, as `report.json` stores it under `review.answers`: lenient like the stored findings. */
export const storedReviewVisualAnswerSchema = z.object({ route: z.string(), viewport: z.number(), question: z.number(), found: z.boolean() });

/**
 * An answered question of a page, as `report.json` stores it under `review.pageAnswers`. A key of its own, so a reader that
 * needs a `viewport` in every entry of `answers` still reads the report.
 */
export const storedReviewPageAnswerSchema = z.object({ route: z.string(), question: z.number(), found: z.boolean() });

/**
 * A finding of an earlier run's review that the pack listed as known, as the ingest copies it from the pack into
 * `review.known`: it was not checked again, it counts in no total and gates nothing. `run` is the run whose review wrote it.
 */
export const storedReviewKnownSchema = z.object({
  route: z.string(),
  url: z.string(),
  category: z.enum(REVIEW_CATEGORIES),
  severity: z.enum(REVIEW_LEVELS),
  title: z.string(),
  run: z.string(),
  /** the reviewer of this run says it is no longer there */
  gone: z.boolean().optional(),
});

/**
 * A picture job that no reader did for this run: the pack found that it shows what an earlier job showed, and gave it that
 * job's answer. `run` is the run it was read in and `readAt` the time of its ingest.
 */
export const storedReviewStoredAnswerSchema = z.object({
  job: z.string(),
  routes: z.array(z.string()),
  model: z.string().optional(),
  run: z.string(),
  readAt: z.string(),
});

/** At most this many left-out route names are stored in `review.coverage.leftOut`; `leftOutMore` counts the rest (D314). */
export const MAX_COVERAGE_LEFT_OUT = 200;

/** What a review pack offered and what the reviewer said it looked at, as `report.json` stores it under `review.coverage` (D314): lenient like the stored findings. */
export const storedReviewCoverageSchema = z.object({
  offered: z.array(z.object({ route: z.string(), urls: z.array(z.string()) })),
  widths: z.array(z.number()),
  runWidths: z.array(z.number()),
  notReviewable: z.array(z.string()),
  leftOut: z.array(z.string()),
  leftOutMore: z.number().int().min(0),
  /** the routes that were read, pictures and text: every job that shows them was answered. Absent when there is none, and before 0.8. */
  read: z.array(z.string()).optional(),
  /** the routes `--skip-unchanged` left out, because an earlier review had read the same pictures and text */
  unchanged: z.array(z.string()).optional(),
  reviewed: z.array(z.object({ route: z.string(), url: z.string().optional(), viewports: z.array(z.number()).optional() })).optional(),
});

/** `pages`: the review of a pack of routes; `judge-only`: only verdicts on invariants, no page was reviewed (D314). */
export const REVIEW_KINDS = ['pages', 'judge-only'] as const;

/**
 * One entry of the reviewer's own statement of what it looked at: a route of the pack, optionally the URL and the widths.
 * `route`, `url` and `viewports` are checked against the pack in `validateReviewAnswer`.
 */
export const reviewedEntrySchema = z
  .object({
    route: z.string().min(1).max(500),
    url: z.string().min(1).max(2000).optional(),
    viewports: z.array(z.number().int().min(1)).max(MAX_REVIEWED_VIEWPORTS).optional(),
  })
  .strict();

/** The one line a bad `appVersion` earns, whatever is wrong with it (a type, a length, a character): the allowlist of every source of `run.app` (D347, D348). */
const APP_VERSION_MESSAGE = `must be ${APP_VERSION_RULE}`;

/**
 * A known finding of an earlier run that the reviewer says is no longer there: its route and its title as the pack printed
 * them. The ingest refuses one the pack does not list. A title is longer printed than stored when it shows hidden characters.
 */
export const reviewGoneSchema = z.object({ route: z.string().min(1).max(500), title: z.string().min(1).max(600) }).strict();

/** A finding of an answer file by its place: the name of the file and the number of the finding in it, from 0. */
const reviewRefSchema = z.string().max(300).regex(/^[^#\n]+#\d{1,4}$/, 'must be a file name and the place of a finding, such as visual-answer-1.json#0');

/** A finding of an answer file that the reviewer does not report, with the reason, which the ingest prints (D532). */
/** A finding of an answer file by its name, or a finding of the code checks by its id. */
const reviewNameSchema = z.string().max(300).regex(/^(?:[0-9a-f]{12}|[^#\n]+#\d{1,4})$/, 'must be the id of a finding of the code checks, such as 3f9a1c0b2d4e, or a file name and the place of a finding, such as answer.json#0');

/**
 * A finding that is not reported (D555): because it is wrong, with what was checked, or because it repeats another. There
 * is no third reason: what is small and true stays, as `low`.
 */
export const reviewLeaveOutSchema = z.discriminatedUnion('kind', [
  z.object({ finding: reviewRefSchema, kind: z.literal('wrong'), checked: z.string().trim().min(1).max(300) }).strict(),
  // a finding of an earlier run has no name: it is told by its route and title, as in `gone`
  z.object({ finding: reviewRefSchema, kind: z.literal('repeat'), of: z.union([reviewNameSchema, reviewGoneSchema]) }).strict(),
]);

/** Said for an entry of `leaveOut` that is neither kind, whatever is wrong with it. */
const LEAVE_OUT_FORM =
  'an entry is {"finding": "<file>#<n>", "kind": "wrong", "checked": "<what you looked at and what it shows, at most 300 characters>"} or {"finding": "<file>#<n>", "kind": "repeat", "of": "<file>#<n> or the id of a finding of the code checks"}; for a finding the pack lists as already reported by an earlier run, "of" is {"route": "<route>", "title": "<title>"}; nothing else leaves a finding out: a small one that is true stays, with "severity": "low"';

/** The bullets of a summary, the characters of one, and the findings one may name (D541). */
export const MAX_SUMMARY_BULLETS = 5;
export const MIN_SUMMARY_BULLETS = 3;
export const MAX_SUMMARY_TEXT = 300;
export const MAX_SUMMARY_FINDINGS = 50;

/** A bullet of the summary as the answer writes it. What it names and counts is checked by the ingest, which knows the run. */
export const reviewSummarySchema = z.object({ text: z.string().trim().min(1).max(MAX_SUMMARY_TEXT), findings: z.array(reviewNameSchema).min(1).max(MAX_SUMMARY_FINDINGS) }).strict();

/**
 * A bullet as `report.json` stores it: `findings` are ids of the report's findings, `review` places in `review.findings`,
 * `known` places in `review.known` (a fault of an earlier review; absent when the bullet names none).
 */
export const storedReviewSummarySchema = z.object({ text: z.string(), findings: z.array(z.string()), review: z.array(z.number().int().min(0)), known: z.array(z.number().int().min(0)).optional() });

export const reviewAnswerSchema = z
  .object({
    reviewer: z.object({ model: z.string().max(200).optional(), harness: z.string().max(100).optional() }).strict(),
    findings: z.array(reviewFindingSchema).max(MAX_REVIEW_FINDINGS),
    judgments: z.array(reviewJudgmentSchema).max(MAX_REVIEW_JUDGMENTS).optional(),
    reviewed: z.array(reviewedEntrySchema).max(MAX_REVIEW_REVIEWED).optional(),
    answers: z.array(reviewVisualAnswerSchema).max(MAX_REVIEW_ANSWERS).optional(),
    appVersion: z.string({ error: APP_VERSION_MESSAGE }).regex(APP_VERSION_PATTERN, APP_VERSION_MESSAGE).optional(),
    gone: z.array(reviewGoneSchema).max(MAX_REVIEW_GONE).optional(),
    /** Findings of the answer files that are one problem, the one to keep first (D532). Not stored. */
    same: z.array(z.array(reviewRefSchema).min(2).max(MAX_REVIEW_DECISIONS)).max(MAX_REVIEW_DECISIONS).optional(),
    leaveOut: z.array(reviewLeaveOutSchema).max(MAX_REVIEW_DECISIONS).optional(),
    /** Findings of severity low that only look less tidy: those of one kind become one line of the report (D650). Not stored. */
    small: z.array(reviewRefSchema).max(MAX_REVIEW_DECISIONS).optional(),
    /** What to do, for findings of any file that do not say it (D672). Not stored: it becomes their `suggestion`. */
    fixes: z.array(z.object({ finding: reviewRefSchema, suggestion: z.string().trim().min(1).max(500) }).strict()).max(MAX_REVIEW_DECISIONS).optional(),
    /** What was found and what to do first, for a reader who opens nothing else (D541). Stored as `StoredReviewSummary`. */
    summary: z.array(reviewSummarySchema).max(MAX_SUMMARY_BULLETS).optional(),
    ...reviewOwnShape,
  })
  .strict();

export type ReviewFinding = z.infer<typeof reviewFindingSchema>;
/** A finding after the ingest: one line may hold several small ones (D650). */
export type MergedReviewFinding = ReviewFinding & { small?: ReviewFinding[] };
export type StoredReviewPlace = z.infer<typeof storedReviewPlaceSchema>;
export type StoredReviewFinding = z.infer<typeof storedReviewFindingSchema>;
export type ReviewedEntry = z.infer<typeof reviewedEntrySchema>;
export type ReviewJudgment = z.infer<typeof reviewJudgmentSchema>;
export type StoredReviewJudgment = z.infer<typeof storedReviewJudgmentSchema>;
export type StoredReviewVisualAnswer = z.infer<typeof storedReviewVisualAnswerSchema>;
export type StoredReviewPageAnswer = z.infer<typeof storedReviewPageAnswerSchema>;
export type StoredReviewStoredAnswer = z.infer<typeof storedReviewStoredAnswerSchema>;
export type StoredReviewKnown = z.infer<typeof storedReviewKnownSchema>;
export type ReviewSummaryBullet = z.infer<typeof reviewSummarySchema>;
export type StoredReviewSummary = z.infer<typeof storedReviewSummarySchema>;
export type StoredReviewCoverage = z.infer<typeof storedReviewCoverageSchema>;
export type ReviewAnswer = z.infer<typeof reviewAnswerSchema>;

/** Every finding as it was written: those of a joined line, and not the line (D650). */
export const eachReviewFinding = <T extends object>(findings: ReadonlyArray<T & { small?: readonly T[] | undefined }>): T[] => findings.flatMap((f): T[] => (f.small === undefined ? [f] : [...f.small]));

export type ReviewAnswerResult = { ok: true; answer: ReviewAnswer } | { ok: false; errors: string[] };

/**
 * What the run holds that an answer may point at: the routes of its page passes, the widths they were made at, and the
 * invariants the pack asks a verdict for (`count` per spec; an empty list when the pack had none). `pack` is what
 * `review/pack.json` offers: the URLs of each route it holds (its own and its variants) and the widths of its screenshots;
 * absent when the run has no readable pack, and then an answer may not name a `url` or a `reviewed` list.
 */
export interface ReviewAnswerContext {
  routes: string[];
  widths: number[];
  invariants: Array<{ specId: string; count: number }>;
  pack?: { routes: Array<{ route: string; urls: string[] }>; widths: number[] };
  /** the answer is one file of several that are merged: an invariant with no verdict here is not yet a problem (D443) */
  partial?: boolean;
  /** the file is the answer of the visual pass: each of its findings needs a `loss` (D443) */
  visual?: boolean;
  /** the ids of the user's instructions that the pack gives (D595); absent when it gives none */
  instructions?: string[];
}

/** How many values an error offers instead of a wrong one. */
const MAX_OFFERED = 10;

/** `write one of a, b`: what an answer may say in place of a value the pack did not give. */
const oneOf = (values: readonly string[]): string =>
  `write one of ${values.slice(0, MAX_OFFERED).join(', ')}${values.length > MAX_OFFERED ? ` (and ${values.length - MAX_OFFERED} more, in the pack)` : ''}`;

/** The keys an answer takes at the place of `path`, read from its JSON Schema: a reader who wrote another sees what there is. */
function acceptedKeys(path: ReadonlyArray<PropertyKey>): string[] {
  let at = reviewAnswerJsonSchema() as Record<string, unknown> | undefined;
  for (const key of path) {
    const next = typeof key === 'number' ? at?.['items'] : isRecord(at?.['properties']) ? at['properties'][String(key)] : undefined;
    at = isRecord(next) ? next : undefined;
  }
  return isRecord(at?.['properties']) ? Object.keys(at['properties']) : [];
}

export const jsonPath = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>((out, key) => (typeof key === 'number' ? `${out}[${key}]` : out === '' ? String(key) : `${out}.${String(key)}`), '') || '(root)';

/** Where an error sorts: top-level and finding problems, then `reviewed`, `answers`, `instructions`, `ideas`, judgment problems, then the missing verdicts. */
type Group = 'findings' | 'reviewed' | 'answers' | 'instructions' | 'ideas' | 'judgments' | 'missing';
interface Found {
  group: Group;
  index: number;
  text: string;
}
const GROUP_ORDER: Record<Group, number> = { findings: 0, reviewed: 1, answers: 2, instructions: 3, ideas: 4, judgments: 5, missing: 6 };

/** The groups whose problems are filed by the place of their entry, as `findings` is. */
const LISTS: ReadonlySet<PropertyKey> = new Set<Group>(['judgments', 'reviewed', 'answers', 'instructions', 'ideas']);
const entryIndex = (path: ReadonlyArray<PropertyKey>): number => (typeof path[1] === 'number' ? path[1] : -1);

const NO_PACK = 'the answer names url or reviewed, and this run has no review pack; run smokejumper review <run> first';
/** A `url` that passed the shape (1 to 2000 characters): one that did not has its shape error and is not also checked against the pack. */
const isShapedUrl = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 2000;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const MAX_ROUTES_LISTED = 20;

/** The routes an answer may name, for the one line that follows a wrong route: at most 20, then how many more. */
export function routesLine(routes: string[]): string {
  if (routes.length === 0) return 'routes of this run: none';
  const more = routes.length - MAX_ROUTES_LISTED;
  return `routes of this run: ${routes.slice(0, MAX_ROUTES_LISTED).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * The errors the `url` of a finding and the `reviewed` list earn against `review/pack.json`: a URL must be one the pack
 * offered for the route, a `reviewed` route a route of the pack, a `reviewed` width a width of the pack. A value that
 * already failed the shape (not a string, not a whole number) has its shape error and no second one. With no pack in the
 * context, naming a `url` or a non-empty `reviewed` is the one error `NO_PACK`.
 */
function checkPackReferences(findings: unknown[], reviewed: unknown[], ctx: ReviewAnswerContext, found: Found[]): void {
  const pack = ctx.pack;
  if (pack === undefined) {
    const namesUrl = findings.some((f) => isRecord(f) && typeof f.url === 'string');
    if (namesUrl || reviewed.length > 0) found.push({ group: 'findings', index: -1, text: NO_PACK });
    return;
  }
  const offered = new Map(pack.routes.map((r) => [r.route, new Set(r.urls)]));
  const notOffered = (index: number, group: 'findings' | 'reviewed', route: string): void => {
    const urls = [...(offered.get(route) ?? [])];
    found.push({ group, index, text: `${group}[${index}].url: not a URL the pack offered for route ${route}; ${urls.length === 0 ? '' : `${oneOf(urls)}, or `}leave "url" out` });
  };
  findings.forEach((item, index) => {
    if (!isRecord(item) || typeof item.route !== 'string' || !isShapedUrl(item.url)) return;
    // a route that is not a route of the run has its own error
    if (ctx.routes.includes(item.route) && offered.get(item.route)?.has(item.url) !== true) notOffered(index, 'findings', item.route);
  });
  reviewed.forEach((item, index) => {
    if (!isRecord(item) || typeof item.route !== 'string' || item.route === '') return;
    const urls = offered.get(item.route);
    if (urls === undefined) {
      found.push({ group: 'reviewed', index, text: `reviewed[${index}].route: not a route of the pack; ${offered.size === 0 ? 'it holds none: leave the entry out' : oneOf([...offered.keys()])}` });
      return;
    }
    if (isShapedUrl(item.url) && !urls.has(item.url)) notOffered(index, 'reviewed', item.route);
    (Array.isArray(item.viewports) ? item.viewports : []).forEach((width: unknown, j) => {
      if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || pack.widths.includes(width)) return;
      found.push({ group: 'reviewed', index, text: `reviewed[${index}].viewports[${j}]: not a width of the pack (${pack.widths.join(', ')})` });
    });
  });
}

/** The errors a judgment's `specId` and `index` earn against the pack, and the (spec, index) slots the answer gave a verdict for. */
function checkJudgments(judgments: unknown[], invariants: Map<string, number>, found: Found[]): Set<string> {
  const given = new Set<string>();
  judgments.forEach((item: unknown, index) => {
    const j = (typeof item === 'object' && item !== null ? item : {}) as { specId?: unknown; index?: unknown };
    // a verdict that failed the shape (no usable specId or index) already has its shape error: no second error for the same field
    if (typeof j.specId !== 'string' || j.specId === '') return;
    const count = invariants.get(j.specId);
    if (count === undefined) {
      found.push({ group: 'judgments', index, text: `judgments[${index}].specId: ${JSON.stringify(j.specId)} is not a spec of this pack (it has: ${[...invariants.keys()].join(', ')})` });
      return;
    }
    if (typeof j.index !== 'number' || !Number.isInteger(j.index) || j.index < 0) return;
    if (j.index >= count) {
      found.push({ group: 'judgments', index, text: `judgments[${index}].index: ${j.index} is out of range (spec ${j.specId} has ${count} ${count === 1 ? 'invariant: 0' : `invariants: 0 to ${count - 1}`})` });
      return;
    }
    const slot = `${j.specId}\u0000${j.index}`;
    if (given.has(slot)) found.push({ group: 'judgments', index, text: `judgments[${index}]: a second verdict for spec ${j.specId} invariant ${j.index}; leave one` });
    given.add(slot);
  });
  return given;
}

/** The problems zod found in the answer, each filed under the group (findings, reviewed, judgments) of its path. */
function schemaProblems(issues: z.core.$ZodIssue[], found: Found[]): void {
  const badEntries = new Set<number>();
  for (const issue of issues) {
    const top = issue.path[0];
    // one line per entry, with both forms: "unknown key" and "expected string" would not say which form was meant
    if (top === 'leaveOut' && typeof issue.path[1] === 'number') {
      if (!badEntries.has(issue.path[1])) found.push({ group: 'findings', index: -1, text: `leaveOut[${issue.path[1]}]: ${LEAVE_OUT_FORM}` });
      badEntries.add(issue.path[1]);
      continue;
    }
    const group: Group = top !== undefined && LISTS.has(top) ? (top as Group) : 'findings';
    // -1 for a problem of the list itself (its length, its type) and of a key outside every list
    const index = top === group ? entryIndex(issue.path) : -1;
    if (issue.code === 'unrecognized_keys') {
      const accepted = acceptedKeys(issue.path);
      for (const key of issue.keys) found.push({ group, index, text: `${jsonPath([...issue.path, key])}: unknown key; take it out${accepted.length === 0 ? '' : ` (accepted: ${accepted.join(', ')})`}` });
    } else {
      found.push({ group, index, text: `${jsonPath(issue.path)}: ${issue.message}` });
    }
  }
}

/**
 * Each finding's route is a route of the run and its viewport, when given, a width of it. A route of `alsoOn` counts as a
 * page with the fault, so it is one the pack showed; a pack of invariants only holds no route and says nothing here.
 */
function checkFindingRoutes(findings: unknown[], ctx: ReviewAnswerContext, found: Found[]): void {
  let badRoute = false;
  const shown = ctx.pack?.routes.map((r) => r.route) ?? [];
  findings.forEach((item: unknown, index) => {
    const f = (typeof item === 'object' && item !== null ? item : {}) as { route?: unknown; alsoOn?: unknown; viewport?: unknown };
    const notOfRun = (path: string, route: unknown) => {
      if (typeof route !== 'string' || route === '' || ctx.routes.includes(route)) return;
      badRoute = true;
      found.push({ group: 'findings', index, text: `findings[${index}].${path}: ${JSON.stringify(route)} is not a route of this run` });
    };
    notOfRun('route', f.route);
    const notShown = (path: string, route: unknown) => {
      if (shown.length === 0 || typeof route !== 'string' || !ctx.routes.includes(route) || shown.includes(route)) return;
      found.push({ group: 'findings', index, text: `findings[${index}].${path}: ${JSON.stringify(route)} is not a route of the pack; ${oneOf(shown)}` });
    };
    if (Array.isArray(f.alsoOn)) {
      f.alsoOn.forEach((route: unknown, i) => {
        notOfRun(`alsoOn[${i}]`, route);
        notShown(`alsoOn[${i}]`, route);
      });
    }
    if (typeof f.viewport === 'number' && Number.isInteger(f.viewport) && f.viewport >= 1 && !ctx.widths.includes(f.viewport)) {
      found.push({ group: 'findings', index, text: `findings[${index}].viewport: ${f.viewport} is not a width of this run (widths: ${ctx.widths.join(', ')})` });
    }
  });
  // the routes once, first (index -1 sorts before every finding), so a long list is not repeated per error or cut off by a cap
  if (badRoute) found.push({ group: 'findings', index: -1, text: routesLine(ctx.routes) });
}

/** A finding of the visual pass says what a visitor loses. A `loss` that is there and of a bad shape has its shape error. */
function checkLosses(findings: unknown[], found: Found[]): void {
  findings.forEach((item, index) => {
    if (!isRecord(item)) return;
    const { loss } = item;
    if (loss === undefined || (typeof loss === 'string' && loss !== '' && loss.trim() === '')) {
      found.push({ group: 'findings', index, text: `findings[${index}].loss: a finding of the visual pass needs one (what a visitor cannot do, misreads, misses or mistrusts)` });
    }
  });
}

/** Each answered question names a route of the run and, when it names one, a width of it; none is answered twice. */
function checkAnswers(answers: unknown[], ctx: ReviewAnswerContext, found: Found[]): void {
  const given = new Set<string>();
  answers.forEach((item, index) => {
    // an entry that failed the shape has its shape error: no second one for the same field
    if (!reviewVisualAnswerSchema.safeParse(item).success) return;
    const a = item as z.infer<typeof reviewVisualAnswerSchema>;
    const at = (text: string) => found.push({ group: 'answers', index, text: `answers[${index}]${text}` });
    if (!ctx.routes.includes(a.route)) return void at(`.route: ${JSON.stringify(a.route)} is not a route of this run`);
    if (a.viewport !== undefined && !ctx.widths.includes(a.viewport)) return void at(`.viewport: ${a.viewport} is not a width of this run (widths: ${ctx.widths.join(', ')})`);
    const slot = `${a.route}\u0000${a.viewport}\u0000${a.question}`;
    if (given.has(slot)) at(`: a second answer for ${a.route}${a.viewport === undefined ? '' : ` at ${a.viewport} px`}, question ${a.question}; leave one`);
    given.add(slot);
  });
}

/** Every invariant of the pack has one verdict; with no invariants in the pack, no verdicts are expected. */
function checkJudgmentCoverage(given: unknown[], ctx: ReviewAnswerContext, found: Found[]): void {
  if (ctx.invariants.length === 0) {
    if (given.length > 0) found.push({ group: 'judgments', index: -1, text: 'judgments: this pack has no invariants to judge; leave the key out' });
    return;
  }
  const invariants = new Map(ctx.invariants.map((i) => [i.specId, i.count]));
  const slots = checkJudgments(given, invariants, found);
  if (ctx.partial === true) return;
  const specIds = [...invariants.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const specId of specIds) {
    for (let i = 0; i < (invariants.get(specId) ?? 0); i += 1) {
      if (!slots.has(`${specId}\u0000${i}`)) found.push({ group: 'missing', index: -1, text: `judgments: no verdict for spec ${specId} invariant ${i}; add one, "unsure" when you cannot tell` });
    }
  }
}

/** What names an instruction of the user or a page of an idea, checked against the pack (D595, D596). */
function checkOwn(answer: { findings?: unknown; instructions?: unknown; ideas?: unknown }, ctx: ReviewAnswerContext, found: Found[]): void {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const ids = ctx.instructions ?? [];
  const add = (group: Group, problems: OwnProblem[]): void => void found.push(...problems.map((p) => ({ group, ...p })));
  add('findings', findingInstructionProblems(list(answer.findings), ids));
  add('instructions', instructionResultProblems(list(answer.instructions), ids));
  add('ideas', ideaPageProblems(list(answer.ideas), ctx.routes, ctx.pack?.routes.map((r) => r.route) ?? [], oneOf));
}

/**
 * Checks the answer a reviewer wrote against `reviewAnswerSchema`, then against the run: each finding's `route` is a
 * route of the run and its `viewport`, when given, a width of the run; each judgment names a spec of the pack and an
 * invariant in range, once, and every invariant of the pack has a verdict. Every problem is listed, one line each, with
 * the JSON path (`findings[2].category: ...`), so the writer can fix them all in one pass; when a route is wrong, one
 * extra line first lists the routes of the run (at most 20) once (D233).
 *
 * With `ctx.pack` the answer is checked against the review pack too: a finding's `url` is a URL the pack offered for its
 * route, a `reviewed` entry's `route` a route of the pack and its `url` and `viewports` ones the pack offered
 * (`checkPackReferences`); with no pack, an answer that names a `url` or a non-empty `reviewed` gets the one line `NO_PACK`.
 *
 * Order of the lines: problems of the answer itself and of `findings[]` first (in finding order), then those of
 * `reviewed[]` in entry order, then those of `judgments[]` in judgment order, then `judgments: no verdict for spec <id> invariant <n>` for each invariant left
 * without one, in (specId, index) order. An answer with `judgments` when the pack has no invariants gets the one line
 * `judgments: this pack has no invariants to judge; leave the key out`; an empty `judgments` list there is fine.
 */
export function validateReviewAnswer(raw: unknown, ctx: ReviewAnswerContext): ReviewAnswerResult {
  const found: Found[] = [];
  const parsed = reviewAnswerSchema.safeParse(raw);
  if (!parsed.success) schemaProblems(parsed.error.issues, found);
  const answer = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as { findings?: unknown; judgments?: unknown; reviewed?: unknown; answers?: unknown }) : undefined;
  const findings = answer?.findings;
  if (answer !== undefined) {
    checkPackReferences(Array.isArray(findings) ? findings : [], Array.isArray(answer.reviewed) ? answer.reviewed : [], ctx, found);
  }
  if (Array.isArray(findings)) checkFindingRoutes(findings, ctx, found);
  if (answer !== undefined) checkOwn(answer, ctx, found);
  if (Array.isArray(findings) && ctx.visual === true) checkLosses(findings, found);
  if (Array.isArray(answer?.answers)) checkAnswers(answer.answers, ctx, found);
  const judgments = answer?.judgments;
  if (answer !== undefined && (judgments === undefined || Array.isArray(judgments))) checkJudgmentCoverage(judgments ?? [], ctx, found);
  if (found.length > 0 || !parsed.success) {
    const sorted = found.map((e, i) => ({ ...e, i })).sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || a.index - b.index || a.i - b.i);
    return { ok: false, errors: sorted.map((e) => e.text) };
  }
  return { ok: true, answer: parsed.data };
}

/** The JSON Schema of `reviewAnswerSchema`, written to `findings.schema.json` for the agent that writes the answer. */
export function reviewAnswerJsonSchema(): object {
  return z.toJSONSchema(reviewAnswerSchema, { io: 'input' });
}
