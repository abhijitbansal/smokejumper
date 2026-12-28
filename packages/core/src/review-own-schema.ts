/**
 * The two parts of a review that are not findings (D595, D596): what became of each of the user's instructions, and the
 * usability ideas. As the answer writes them (closed, bounded), and as `report.json` stores them (lenient, like the findings).
 */
import { z } from 'zod';

/** The most results one answer file holds; a pack gives far fewer ids than this. */
const MAX_INSTRUCTION_RESULTS = 500;
const MAX_NOTE = 300;
/** What a reviewer can say of one instruction. `report.json` adds `unanswered`, for one that no answer file said anything of. */
export const INSTRUCTION_RESULTS = ['holds', 'broken', 'unsure'] as const;

/** The most ideas one answer file holds; the tool keeps at most 3 a page and 10 a run of them (`review-ideas.ts` of the CLI). */
const MAX_ANSWERED_IDEAS = 200;
export const MAX_IDEAS_PER_PAGE = 3;
export const MAX_IDEAS_PER_RUN = 10;

export const reviewInstructionIdSchema = z.string().min(1).max(20);

export const reviewInstructionResultSchema = z
  .object({ id: reviewInstructionIdSchema, result: z.enum(INSTRUCTION_RESULTS), note: z.string().trim().min(1).max(MAX_NOTE).optional() })
  .strict();

/** A field of an idea: a missing and a blank one get the same words, which say what the field is for. */
const ideaText = (max: number, what: string) => {
  const message = `an idea needs ${what} (1 to ${max} characters)`;
  return z.string({ error: message }).trim().min(1, message).max(max, message);
};

export const reviewIdeaSchema = z
  .object({
    title: ideaText(120, 'a title'),
    page: ideaText(500, 'the route of its page'),
    evidence: ideaText(500, 'evidence: what is on the page, with a count, a quote or a box'),
    suggestion: ideaText(500, 'one concrete change'),
  })
  .strict();

export const reviewOwnShape = {
  instructions: z.array(reviewInstructionResultSchema).max(MAX_INSTRUCTION_RESULTS).optional(),
  ideas: z.array(reviewIdeaSchema).max(MAX_ANSWERED_IDEAS).optional(),
};

/** An instruction of the user as `report.json` stores it under `review.instructions`: in the user's words, with what became of it. */
export const storedReviewInstructionSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** the page an instruction of a spec is for; absent for one of the config, which holds for every page */
  route: z.string().optional(),
  result: z.enum([...INSTRUCTION_RESULTS, 'unanswered']),
  note: z.string().optional(),
});

/** A usability idea as `report.json` stores it under `review.ideas`. `bench` reads these four names. */
export const storedReviewIdeaSchema = z.object({ title: z.string(), page: z.string(), evidence: z.string(), suggestion: z.string() });

export type ReviewInstructionResult = z.infer<typeof reviewInstructionResultSchema>;
export type ReviewIdea = z.infer<typeof reviewIdeaSchema>;
export type StoredReviewInstruction = z.infer<typeof storedReviewInstructionSchema>;
export type StoredReviewIdea = z.infer<typeof storedReviewIdeaSchema>;

/** The line for an id that the pack did not give; `ids` are those it gave. */
const unknownId = (id: string, ids: readonly string[]): string =>
  ids.length === 0 ? 'this pack has no instructions; leave the key out' : `${JSON.stringify(id)} is not an instruction of this pack (it has: ${ids.join(', ')})`;

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** An error of one entry: the index it sorts by and its line. */
export interface OwnProblem {
  index: number;
  text: string;
}

/** `findings[i].instruction` must be an id of the pack. A value that is no id has its shape error and no second one. */
export function findingInstructionProblems(findings: readonly unknown[], ids: readonly string[]): OwnProblem[] {
  return findings.flatMap((finding, index) => {
    const { instruction } = record(finding);
    if (!reviewInstructionIdSchema.safeParse(instruction).success || ids.includes(instruction as string)) return [];
    return [{ index, text: `findings[${index}].instruction: ${unknownId(instruction as string, ids)}` }];
  });
}

/** Each result names an id of the pack, once. */
export function instructionResultProblems(results: readonly unknown[], ids: readonly string[]): OwnProblem[] {
  const given = new Set<string>();
  return results.flatMap((entry, index) => {
    const { id } = record(entry);
    if (!reviewInstructionIdSchema.safeParse(id).success) return [];
    if (!ids.includes(id as string)) return [{ index, text: `instructions[${index}].id: ${unknownId(id as string, ids)}` }];
    if (given.has(id as string)) return [{ index, text: `instructions[${index}]: a second result for ${id as string}; leave one` }];
    given.add(id as string);
    return [];
  });
}

/** The page of an idea is a route of the run and, when the pack shows routes, one of those; `oneOf` says which there are. */
export function ideaPageProblems(ideas: readonly unknown[], routes: readonly string[], shown: readonly string[], oneOf: (values: readonly string[]) => string): OwnProblem[] {
  return ideas.flatMap((idea, index) => {
    const { page } = record(idea);
    if (typeof page !== 'string' || page.trim() === '') return [];
    const of = !routes.includes(page) ? 'this run' : shown.length > 0 && !shown.includes(page) ? 'the pack' : undefined;
    return of === undefined ? [] : [{ index, text: `ideas[${index}].page: ${JSON.stringify(page)} is not a route of ${of}; ${oneOf(shown.length > 0 ? shown : routes)}` }];
  });
}
