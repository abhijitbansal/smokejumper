import { z } from 'zod';

/** What the answer of a review (the file `smokejumper review --ingest` reads) may hold: closed objects, bounded text (D233). */
export const REVIEW_CATEGORIES = ['wording', 'visual', 'layout', 'ux', 'content', 'consistency', 'accessibility', 'other'] as const;
export const REVIEW_LEVELS = ['high', 'medium', 'low'] as const;

export const MAX_REVIEW_FINDINGS = 200;

export const reviewFindingSchema = z
  .object({
    route: z.string().min(1),
    viewport: z.number().int().min(1).optional(),
    category: z.enum(REVIEW_CATEGORIES),
    severity: z.enum(REVIEW_LEVELS),
    confidence: z.enum(REVIEW_LEVELS),
    title: z.string().min(1).max(120),
    detail: z.string().min(1).max(1000),
    evidence: z.string().min(1).max(500),
    suggestion: z.string().max(500).optional(),
  })
  .strict();

export const reviewAnswerSchema = z
  .object({
    reviewer: z.object({ model: z.string().optional(), harness: z.string().optional() }).strict(),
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

/**
 * Checks the answer a reviewer wrote against `reviewAnswerSchema`, then against the run: each finding's `route` is a
 * route of the run and its `viewport`, when given, a width of the run. Every problem is listed, one line each, with
 * the JSON path (`findings[2].category: ...`), so the writer can fix them all in one pass (D233).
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
    findings.forEach((item: unknown, index) => {
      const f = (typeof item === 'object' && item !== null ? item : {}) as { route?: unknown; viewport?: unknown };
      if (typeof f.route === 'string' && f.route !== '' && !ctx.routes.includes(f.route)) {
        found.push({ index, text: `findings[${index}].route: ${JSON.stringify(f.route)} is not a route of this run (routes: ${ctx.routes.join(', ')})` });
      }
      if (typeof f.viewport === 'number' && Number.isInteger(f.viewport) && f.viewport >= 1 && !ctx.widths.includes(f.viewport)) {
        found.push({ index, text: `findings[${index}].viewport: ${f.viewport} is not a width of this run (widths: ${ctx.widths.join(', ')})` });
      }
    });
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
