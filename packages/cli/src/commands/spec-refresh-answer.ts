import { duplicateFlowIds, PlannerOutputSchema } from '@smokejumper/ai';
import { jsonPath, redactDeep, redactText } from '@smokejumper/core';
import { CRITICALITIES, MAX_SUMMARY_CHARS, MAX_TAGS, specFingerprint, TAG_PATTERN, type Criticality, type Flow, type RefreshKey, type Spec, type SpecFrontmatter } from '@smokejumper/spec';
import { z } from 'zod';
import { plainLine } from '../text';

/**
 * What a model may say about a spec it was offered for refresh (v0.3). One update names a spec by its id (a lookup key
 * into the specs the pack offered, nothing else) and at least one of the six fields a refresh may set. The limits are
 * the planner's own (`PlannerOutputSchema`), so they have one source; the keys are closed, so an answer cannot name a
 * `status`, a `reviewed` stamp or any other key of a spec.
 */

export const MAX_SPEC_UPDATES = 200;
/** An id the model wrote is echoed in an error line; a longer one is a shape error and is not looked up. */
const MAX_SPEC_ID_CHARS = 200;

export type RefreshField = Exclude<RefreshKey, 'reviewed'>;
export const UPDATE_FIELDS = ['purpose', 'summary', 'flows', 'invariants', 'criticality', 'tags'] as const satisfies readonly RefreshField[];
const UPDATE_FIELDS_LINE = UPDATE_FIELDS.join(', ');

export interface SpecUpdate {
  specId: string;
  purpose?: string;
  summary?: string;
  flows?: Flow[];
  invariants?: string[];
  criticality?: Criticality;
  tags?: string[];
}

// The planner's members, each with its default taken off: the planner's `flows` and `invariants` default to `[]`, and a
// default here would turn "the update does not name flows" into "set flows to none" and wipe a draft's flows.
const planner = PlannerOutputSchema.shape;
const TAG_MESSAGE = `a tag is lowercase letters, digits and "-", 1 to 32 characters, starting with a letter or digit (${TAG_PATTERN})`;

const TagsSchema = z
  .array(z.string().regex(TAG_PATTERN, TAG_MESSAGE))
  .max(MAX_TAGS, `at most ${MAX_TAGS} tags`)
  .superRefine((tags, ctx) => {
    const seen = new Set<string>();
    tags.forEach((tag, i) => {
      if (seen.has(tag)) ctx.addIssue({ code: 'custom', message: `tag "${tag}" is listed twice`, path: [i] });
      seen.add(tag);
    });
  });

/** One update: `specId` plus at least one of purpose, summary, flows, invariants, criticality, tags. Closed. */
export const SpecUpdateSchema = z
  .strictObject({
    specId: z.string().min(1).max(MAX_SPEC_ID_CHARS),
    purpose: planner.purpose.optional(),
    summary: z.string().min(1, 'must not be empty').max(MAX_SUMMARY_CHARS, `at most ${MAX_SUMMARY_CHARS} characters`).optional(),
    flows: planner.flows.unwrap().optional(),
    invariants: planner.invariants.unwrap().optional(),
    criticality: z.enum(CRITICALITIES, { error: `must be one of ${CRITICALITIES.join(', ')}` }).optional(),
    tags: TagsSchema.optional(),
  })
  .superRefine((update, ctx) => {
    if (UPDATE_FIELDS.every((field) => update[field] === undefined)) {
      ctx.addIssue({ code: 'custom', message: `an update needs at least one of ${UPDATE_FIELDS_LINE}` });
    }
    // the planner's rule lives on its whole object, not on a member, so it is added back here (shared, not copied)
    for (const { index, id } of duplicateFlowIds(update.flows ?? [])) {
      ctx.addIssue({ code: 'custom', path: ['flows', index, 'id'], message: `duplicate flow id "${id}"` });
    }
  }) satisfies z.ZodType<SpecUpdate>;

/** A spec a pack offers for refresh, as `pack.json` stores it. */
export interface OfferedSpec {
  specId: string;
  relFile: string;
  route: string;
  status: 'draft' | 'approved';
  fingerprint: string;
  fields: Pick<SpecFrontmatter, RefreshField>;
}

const OfferedFlowSchema = z.strictObject({ id: z.string(), steps: z.array(z.string()), expect: z.string().optional() });

/** For reading `pack.json` back: closed, so a pack from another tool version or an edited one is refused. */
export const OfferedSpecSchema = z.strictObject({
  specId: z.string().min(1),
  relFile: z.string().min(1),
  route: z.string().min(1),
  status: z.enum(['draft', 'approved']),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/, 'a fingerprint is 64 lowercase hex characters'),
  fields: z.strictObject({
    purpose: z.string(),
    summary: z.string().optional(),
    flows: z.array(OfferedFlowSchema),
    invariants: z.array(z.string()),
    criticality: z.enum(CRITICALITIES).optional(),
    tags: z.array(z.string()).optional(),
  }),
}) satisfies z.ZodType<OfferedSpec>;

/**
 * The specs whose route is in `routes`, by id, each with the fingerprint of the file now and a copy of its refreshable fields.
 * The text of the copy is redacted, as the judge pack redacts the same fields: `pack.json`, `pack.md` and the model never
 * hold a secret that a spec's text carries. The fingerprint is of the real spec. A model that repeats a masked value
 * differs from the spec; `planRefresh` reads that as no change.
 */
export function offeredSpecs(specs: readonly Spec[], routes: ReadonlySet<string>): OfferedSpec[] {
  return specs
    .filter((spec) => routes.has(spec.frontmatter.route))
    .map((spec): OfferedSpec => {
      const f = spec.frontmatter;
      const fields: Pick<SpecFrontmatter, RefreshField> = {
        purpose: redactText(f.purpose),
        flows: redactDeep(structuredClone(f.flows)),
        invariants: f.invariants.map(redactText),
        ...(f.summary === undefined ? {} : { summary: redactText(f.summary) }),
        ...(f.criticality === undefined ? {} : { criticality: f.criticality }),
        ...(f.tags === undefined ? {} : { tags: [...f.tags] }),
      };
      return { specId: spec.id, relFile: spec.relFile, route: f.route, status: f.status, fingerprint: specFingerprint(spec), fields };
    })
    .sort((a, b) => (a.specId < b.specId ? -1 : a.specId > b.specId ? 1 : 0));
}

export type SpecUpdatesResult = { ok: true; updates: SpecUpdate[] } | { ok: false; errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const MAX_LINE_CHARS = 300;
/** An error line is one line of plain text of at most 300 characters: it may hold a key or a value the model wrote, of any length. */
function errorLine(text: string): string {
  const chars = Array.from(plainLine(text));
  return chars.length > MAX_LINE_CHARS ? `${chars.slice(0, MAX_LINE_CHARS).join('')}...` : chars.join('');
}

/** The id of an entry when it has the shape of one (a string of 1 to 200 characters), else undefined: a bad id has its shape error. */
function idOf(entry: unknown): string | undefined {
  const id = isRecord(entry) ? entry.specId : undefined;
  return typeof id === 'string' && id.length >= 1 && id.length <= MAX_SPEC_ID_CHARS ? id : undefined;
}

/**
 * Checks the `specUpdates` of an answer against the specs the pack offered. Every problem is listed, one line each with its
 * JSON path, in entry order, so the writer can fix them all in one pass. `undefined` (no `specUpdates` in the answer) is no
 * update and no error. A spec id is only looked up among `offered`; it is never used as a path or a key.
 */
export function validateSpecUpdates(raw: unknown, offered: readonly OfferedSpec[]): SpecUpdatesResult {
  if (raw === undefined) return { ok: true, updates: [] };
  if (!Array.isArray(raw)) return { ok: false, errors: ['specUpdates: must be a list'] };
  if (raw.length > MAX_SPEC_UPDATES) return { ok: false, errors: [`specUpdates: at most ${MAX_SPEC_UPDATES} updates`] };
  if (raw.length > 0 && offered.length === 0) return { ok: false, errors: ['specUpdates: this pack offers no specs to refresh; leave the key out'] };
  const offeredIds = new Set(offered.map((o) => o.specId));
  const first = new Set<string>();
  const errors: string[] = [];
  const updates: SpecUpdate[] = [];
  raw.forEach((entry: unknown, index) => {
    const at = (path: ReadonlyArray<PropertyKey> = []): string => jsonPath(['specUpdates', index, ...path]);
    const before = errors.length;
    const parsed = SpecUpdateSchema.safeParse(entry);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.code === 'unrecognized_keys') {
          for (const key of issue.keys) errors.push(errorLine(`${at([...issue.path, key])}: unknown key; an update may set ${UPDATE_FIELDS_LINE}`));
        } else {
          errors.push(errorLine(`${at(issue.path)}: ${issue.message}`));
        }
      }
    }
    const specId = idOf(entry);
    if (specId !== undefined) {
      if (!offeredIds.has(specId)) errors.push(errorLine(`${at(['specId'])}: ${JSON.stringify(specId)} is not a spec this pack offers (it offers: ${[...offeredIds].join(', ')})`));
      else if (first.has(specId)) errors.push(errorLine(`${at()}: a second update for spec ${JSON.stringify(specId)}; leave one`));
      else first.add(specId);
    }
    if (parsed.success && errors.length === before) updates.push(parsed.data);
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, updates };
}

/** The `specUpdates` property of an answer's JSON Schema. The duplicate-flow-id rule and "at least one field" are not expressible in it. */
export function specUpdatesJsonSchema(): Record<string, unknown> {
  const { $schema: _draft, ...schema } = z.toJSONSchema(z.array(SpecUpdateSchema).max(MAX_SPEC_UPDATES), { io: 'input' }) as Record<string, unknown>;
  return schema;
}
