import { PlannerOutputSchema } from '@smokejumper/ai';
import { z } from 'zod';
import { MAX_SPEC_UPDATES, OfferedSpecSchema, SpecUpdateSchema, type OfferedSpec } from './spec-refresh-answer';
import { reviewDay } from './spec-refresh-plan';

/**
 * What `plan --pack` and `plan --refresh` record for `plan --ingest` (D237, D333): the evidence as data, and where the answer
 * goes. `schemaVersion: 1`. The keys `kind`, `packedAt` and `refreshable` are additive: a pack of 0.2 has none and is a draft pack.
 */
export interface PlanPack {
  schemaVersion: 1;
  /** absent: a draft pack (`plan --pack`); `refresh`: the pages of specs that exist (`plan --refresh`) */
  kind?: 'refresh';
  /** the ISO time the pack was written (every pack of 0.3 has it); the day of a `reviewed` stamp is its UTC day, not the day of the ingest */
  packedAt?: string;
  /** a refresh pack only: the specs it offers, as the review pack offers them, each with the fingerprint it had when the pack was written */
  refreshable?: OfferedSpec[];
  /** a refresh pack only, written when its pages were read with the config's `http.headers`, `http.credentials` or `SMOKEJUMPER_HEADERS` (D356): the ingest then makes every update a proposal */
  access?: boolean;
  /** absolute: the run directory the pack was written to */
  runDir: string;
  /** absolute: the config the pack was built for; the ingest refuses another project's */
  configPath: string;
  /** absolute: where the drafts are written */
  specsDir: string;
  /** the base URL the pages were read at (`--base-url` included) */
  baseURL: string;
  /** the widths of the config, at whose widest a run plays flows; additive */
  widths?: number[];
  routes: PlanPackRoute[];
  /** absolute: where the agent writes its answer */
  answerPath: string;
  ingestCommand: string;
}

export interface PlanPackRoute {
  /** redacted (a `;jsessionid=` path parameter is `REDACTED`): the form the answer names and the spec gets */
  route: string;
  /** the address the page ended at, same origin as `baseURL`; credentials in it are redacted */
  url: string;
  title: string;
  /** the distinct http(s) links to the origin of `baseURL`, redacted and clipped to 300 characters, at most 100: the page's own before the ones every page of the pack has */
  links: string[];
  /** how many distinct links are not in `links`; absent when all of them are */
  linksLeftOut?: number;
  /** relative to `runDir`; absent when the page gave no screenshot */
  screenshot?: string;
  /** the page at the narrowest of `widths` (`screenshot` is at the widest), relative to `runDir`; absent with one width; additive */
  narrowScreenshot?: string;
  /** the page text (redacted accessibility snapshot), relative to `runDir` */
  snapshot: string;
  /** the page text file was cut at its size limit; additive, like the two lists below */
  textCut?: true;
  /** those of `links` that open a new tab */
  newTabLinks?: string[];
  /** those of `links` that are shown on the wide page and not at the narrowest width */
  narrowHiddenLinks?: string[];
}

const MAX_ROUTE_CHARACTERS = 500;

/**
 * One draft of an answer: the planner's own output schema (`purpose`, up to 5 `flows`, up to 8 `invariants`, the limits of
 * the model path) plus the `route` it is for, with no key the schema does not name. A draft may also carry `summary`,
 * `criticality` and `tags` (D351): the members of an update (`SpecUpdateSchema`), so the limits are the ones a refresh checks.
 */
const planDraftSchema = PlannerOutputSchema.safeExtend({
  route: z.string().min(1).max(MAX_ROUTE_CHARACTERS),
  summary: SpecUpdateSchema.shape.summary,
  criticality: SpecUpdateSchema.shape.criticality,
  tags: SpecUpdateSchema.shape.tags,
}).strict();

const DrafterSchema = z.object({ model: z.string().max(200).optional(), harness: z.string().max(100).optional() }).strict();

/** The answer file of `plan --ingest`: closed objects, the limits of the planner output (D237). */
export const PlanAnswerSchema = z
  .object({
    drafter: DrafterSchema,
    drafts: z.array(planDraftSchema),
  })
  .strict();
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

/** The JSON Schema of the answer, the content of `drafts.schema.json`. The duplicate-flow-id rule is not expressible in it. */
export const planAnswerJsonSchema = (): Record<string, unknown> => z.toJSONSchema(PlanAnswerSchema, { io: 'input' }) as Record<string, unknown>;

/**
 * The answer of a refresh pack (D333): `drafter` and `specUpdates`, closed. The list is only checked for being a list here; each
 * update is checked by `validateSpecUpdates` against the specs the pack offered, which lists every problem with its JSON path.
 */
export const PlanRefreshAnswerSchema = z.object({ drafter: DrafterSchema, specUpdates: z.array(z.unknown()) }).strict();

/** The JSON Schema of a refresh answer, the content of `updates.schema.json`. The duplicate-flow-id rule and "at least one field" are not expressible in it. */
export const planRefreshJsonSchema = (): Record<string, unknown> =>
  z.toJSONSchema(z.object({ drafter: DrafterSchema, specUpdates: z.array(SpecUpdateSchema).max(MAX_SPEC_UPDATES) }).strict(), { io: 'input' }) as Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function isHttpUrl(text: string): boolean {
  try {
    const u = new URL(text);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
const isStringList =(v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** The error for a refresh pack that lacks the keys its ingest needs. It starts with ": " so the file name reads as the subject: `<file>: a refresh pack needs ...`. */
export const REFRESH_PACK_NEEDS = ': a refresh pack needs packedAt and refreshable; build it again with smokejumper plan --refresh';

/**
 * `pack.json` read back, or the reason it cannot be used. A pack is a file on disk that may have been edited or come from
 * another tool version, and the ingest takes the URLs and the specs directory from it, so every field it reads is checked.
 * The keys of D333 too: `kind` is absent or `refresh`; `packedAt` is an ISO date-time with a zone that names a real day (the
 * `reviewed` stamp of a refresh is its day); `refreshable` is a list of offered specs in the closed shape.
 */
export function parsePlanPack(raw: unknown): { pack: PlanPack } | { error: string } {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return { error: 'is not a plan pack (schemaVersion 1)' };
  if (raw.kind !== undefined && raw.kind !== 'refresh') return { error: 'has a "kind" that is not "refresh"' };
  const hasDate = typeof raw.packedAt === 'string' && reviewDay(raw.packedAt) !== null;
  if (raw.kind === 'refresh' && (!hasDate || !Array.isArray(raw.refreshable))) return { error: REFRESH_PACK_NEEDS };
  if (raw.packedAt !== undefined && !hasDate) return { error: 'has a "packedAt" that is not an ISO date-time' };
  if (raw.access !== undefined && typeof raw.access !== 'boolean') return { error: 'has an "access" that is not true or false' };
  if (raw.refreshable !== undefined && !z.array(OfferedSpecSchema).safeParse(raw.refreshable).success) {
    return { error: 'has a "refreshable" list that is not in the shape `plan --refresh` writes' };
  }
  const strings = ['runDir', 'configPath', 'specsDir', 'baseURL', 'answerPath', 'ingestCommand'] as const;
  for (const key of strings) if (typeof raw[key] !== 'string') return { error: `has no "${key}" text` };
  if (!isHttpUrl(raw.baseURL as string)) return { error: 'has a "baseURL" that is not an http(s) URL' };
  if (!Array.isArray(raw.routes)) return { error: 'has no "routes" list' };
  for (const r of raw.routes) {
    const ok =
      isRecord(r) && ['route', 'url', 'title', 'snapshot'].every((k) => typeof r[k] === 'string') && isStringList(r.links) && [r.screenshot, r.narrowScreenshot].every((file) => file === undefined || typeof file === 'string');
    if (!ok) return { error: 'has a route entry that is not in the shape `plan --pack` writes' };
    if (!isHttpUrl(r.url as string)) return { error: `has a route entry whose "url" is not an http(s) URL (route ${JSON.stringify(String(r.route).slice(0, 100))})` };
  }
  return { pack: raw as unknown as PlanPack };
}
