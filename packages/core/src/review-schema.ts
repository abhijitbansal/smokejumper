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

/** The JSON Schema of `reviewAnswerSchema`, written to `findings.schema.json` for the agent that writes the answer. */
export function reviewAnswerJsonSchema(): object {
  return z.toJSONSchema(reviewAnswerSchema, { io: 'input' });
}
