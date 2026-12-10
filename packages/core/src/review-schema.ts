import { z } from 'zod';

/** What the answer of a review (the file `smokejumper review --ingest` reads) may hold: closed objects, bounded text (D233). */
export const REVIEW_CATEGORIES = ['wording', 'visual', 'layout', 'ux', 'content', 'consistency', 'accessibility', 'other'] as const;
export const REVIEW_LEVELS = ['high', 'medium', 'low'] as const;

export const MAX_REVIEW_FINDINGS = 200;

const reviewFindingShape = {
  route: z.string().min(1).max(500),
  viewport: z.number().int().min(1).optional(),
  category: z.enum(REVIEW_CATEGORIES),
  severity: z.enum(REVIEW_LEVELS),
  confidence: z.enum(REVIEW_LEVELS),
  title: z.string().min(1).max(120),
  detail: z.string().min(1).max(1000),
  evidence: z.string().min(1).max(500),
  suggestion: z.string().max(500).optional(),
};

/** A finding as the answer file writes it: closed, so a misspelt key is an error the writer can fix. */
export const reviewFindingSchema = z.object(reviewFindingShape).strict();

/**
 * A finding as `report.json` stores it: read like the rest of the report, so a key a newer writer added is dropped, not
 * an error, and with no length limit (the limits are for the answer being ingested; a hand-edited report or one from a
 * newer writer with longer limits must still parse, or `review` refuses the whole run). The enums stay: they are the
 * type of `Report['review']`.
 */
export const storedReviewFindingSchema = z.object({
  route: z.string(),
  viewport: z.number().optional(),
  category: z.enum(REVIEW_CATEGORIES),
  severity: z.enum(REVIEW_LEVELS),
  confidence: z.enum(REVIEW_LEVELS),
  title: z.string(),
  detail: z.string(),
  evidence: z.string(),
  suggestion: z.string().optional(),
});

export const reviewAnswerSchema = z
  .object({
    reviewer: z.object({ model: z.string().max(200).optional(), harness: z.string().max(100).optional() }).strict(),
    findings: z.array(reviewFindingSchema).max(MAX_REVIEW_FINDINGS),
  })
  .strict();

export type ReviewFinding = z.infer<typeof reviewFindingSchema>;
export type ReviewAnswer = z.infer<typeof reviewAnswerSchema>;

export type ReviewAnswerResult = { ok: true; answer: ReviewAnswer } | { ok: false; errors: string[] };

/** What the run holds that an answer may point at: the routes of its page passes and the widths they were made at. */
export interface ReviewAnswerContext {
  routes: string[];
  widths: number[];
}

const jsonPath = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>((out, key) => (typeof key === 'number' ? `${out}[${key}]` : out === '' ? String(key) : `${out}.${String(key)}`), '') || '(root)';

/** The index of the finding a path belongs to, or -1 for a problem outside `findings[]`: errors are listed in finding order. */
const findingIndex = (path: ReadonlyArray<PropertyKey>): number => (path[0] === 'findings' && typeof path[1] === 'number' ? path[1] : -1);

const MAX_ROUTES_LISTED = 20;

/** The routes an answer may name, for the one line that follows a wrong route: at most 20, then how many more. */
function routesLine(routes: string[]): string {
  if (routes.length === 0) return 'routes of this run: none';
  const more = routes.length - MAX_ROUTES_LISTED;
  return `routes of this run: ${routes.slice(0, MAX_ROUTES_LISTED).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * Checks the answer a reviewer wrote against `reviewAnswerSchema`, then against the run: each finding's `route` is a
 * route of the run and its `viewport`, when given, a width of the run. Every problem is listed, one line each, with
 * the JSON path (`findings[2].category: ...`), so the writer can fix them all in one pass; when a route is wrong, one
 * extra line first lists the routes of the run (at most 20) once (D233).
 */
export function validateReviewAnswer(raw: unknown, ctx: ReviewAnswerContext): ReviewAnswerResult {
  const found: Array<{ index: number; text: string }> = [];
  const parsed = reviewAnswerSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const index = findingIndex(issue.path);
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) found.push({ index, text: `${jsonPath([...issue.path, key])}: unknown key` });
      } else {
        found.push({ index, text: `${jsonPath(issue.path)}: ${issue.message}` });
      }
    }
  }
  const findings = (raw as { findings?: unknown } | null)?.findings;
  if (Array.isArray(findings)) {
    let badRoute = false;
    findings.forEach((item: unknown, index) => {
      const f = (typeof item === 'object' && item !== null ? item : {}) as { route?: unknown; viewport?: unknown };
      if (typeof f.route === 'string' && f.route !== '' && !ctx.routes.includes(f.route)) {
        badRoute = true;
        found.push({ index, text: `findings[${index}].route: ${JSON.stringify(f.route)} is not a route of this run` });
      }
      if (typeof f.viewport === 'number' && Number.isInteger(f.viewport) && f.viewport >= 1 && !ctx.widths.includes(f.viewport)) {
        found.push({ index, text: `findings[${index}].viewport: ${f.viewport} is not a width of this run (widths: ${ctx.widths.join(', ')})` });
      }
    });
    // the routes once, first (index -1 sorts before every finding), so a long list is not repeated per error or cut off by a cap
    if (badRoute) found.push({ index: -1, text: routesLine(ctx.routes) });
  }
  if (found.length > 0 || !parsed.success) {
    return { ok: false, errors: found.map((e, i) => ({ ...e, i })).sort((a, b) => a.index - b.index || a.i - b.i).map((e) => e.text) };
  }
  return { ok: true, answer: parsed.data };
}

/** The JSON Schema of `reviewAnswerSchema`, written to `findings.schema.json` for the agent that writes the answer. */
export function reviewAnswerJsonSchema(): object {
  return z.toJSONSchema(reviewAnswerSchema, { io: 'input' });
}
