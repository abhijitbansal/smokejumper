import { PlannerOutputSchema } from '@smokejumper/ai';
import { z } from 'zod';

/** What `plan --pack` records for `plan --ingest` (D237): the evidence as data, and where the answer goes. `schemaVersion: 1`. */
export interface PlanPack {
  schemaVersion: 1;
  /** absolute: the run directory the pack was written to */
  runDir: string;
  /** absolute: the config the pack was built for; the ingest refuses another project's */
  configPath: string;
  /** absolute: where the drafts are written */
  specsDir: string;
  /** the base URL the pages were read at (`--base-url` included) */
  baseURL: string;
  routes: PlanPackRoute[];
  /** absolute: where the agent writes its answer */
  answerPath: string;
  ingestCommand: string;
}

export interface PlanPackRoute {
  route: string;
  /** the address the page ended at, same origin as `baseURL`; credentials in it are redacted */
  url: string;
  title: string;
  /** same-origin links of the page, redacted like the page text */
  links: string[];
  /** relative to `runDir` */
  screenshot: string;
  /** the page text (redacted accessibility snapshot), relative to `runDir` */
  snapshot: string;
}

const MAX_ROUTE_CHARACTERS = 500;

/**
 * One draft of an answer: the planner's own output schema (`purpose`, up to 5 `flows`, up to 8 `invariants`, the limits of
 * the model path) plus the `route` it is for, with no key the schema does not name.
 */
const planDraftSchema = PlannerOutputSchema.safeExtend({ route: z.string().min(1).max(MAX_ROUTE_CHARACTERS) }).strict();

/** The answer file of `plan --ingest`: closed objects, the limits of the planner output (D237). */
export const PlanAnswerSchema = z
  .object({
    drafter: z.object({ model: z.string().max(200).optional(), harness: z.string().max(100).optional() }).strict(),
    drafts: z.array(planDraftSchema),
  })
  .strict();
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

/** The JSON Schema of the answer, the content of `drafts.schema.json`. The duplicate-flow-id rule is not expressible in it. */
export const planAnswerJsonSchema = (): Record<string, unknown> => z.toJSONSchema(PlanAnswerSchema, { io: 'input' }) as Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/**
 * `pack.json` read back, or the reason it cannot be used. A pack is a file on disk that may have been edited or come from
 * another tool version, and the ingest takes the URLs and the specs directory from it, so every field it reads is checked.
 */
export function parsePlanPack(raw: unknown): { pack: PlanPack } | { error: string } {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return { error: 'is not a plan pack (schemaVersion 1)' };
  const strings = ['runDir', 'configPath', 'specsDir', 'baseURL', 'answerPath', 'ingestCommand'] as const;
  for (const key of strings) if (typeof raw[key] !== 'string') return { error: `has no "${key}" text` };
  if (!Array.isArray(raw.routes)) return { error: 'has no "routes" list' };
  for (const r of raw.routes) {
    const ok = isRecord(r) && ['route', 'url', 'title', 'screenshot', 'snapshot'].every((k) => typeof r[k] === 'string') && isStringList(r.links);
    if (!ok) return { error: 'has a route entry that is not in the shape `plan --pack` writes' };
  }
  return { pack: raw as unknown as PlanPack };
}
