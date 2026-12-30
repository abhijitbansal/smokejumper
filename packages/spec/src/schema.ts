import { z } from 'zod';
import { colorSchemesSchema, type ColorScheme } from './color-schemes';
import type { PerfBudgets } from './perf';
import { InstructionsSchema } from './review-instructions';
import { splitNth } from './nth';

export type SpecStatus = 'draft' | 'approved';
export const CRITICALITIES = ['high', 'normal', 'low'] as const;
export type Criticality = (typeof CRITICALITIES)[number];
export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_TAGS = 10;
export const MAX_SUMMARY_CHARS = 1000;
/** The limits of `reviewer` in `packages/core/src/review-schema.ts`. */
export const MAX_REVIEWED_MODEL_CHARS = 200;
export const MAX_REVIEWED_HARNESS_CHARS = 100;
/** `at` is a calendar date `YYYY-MM-DD` (UTC): the day the pages were read. Written by the CLI, never by a model. */
export interface SpecReviewed {
  at: string;
  model?: string;
  harness?: string;
}
export interface Suppression {
  pattern: string;
  reason?: string;
}
export interface ChecksConfig {
  overflow?: { ignore: Suppression[] };
  /** `crossOrigin: true` also counts requests to origins other than the page's and `apiOrigins` (Task 5.2). */
  'duplicate-requests'?: { allow: Suppression[]; crossOrigin?: boolean };
  console?: { ignore: Suppression[] };
  'failed-requests'?: { allow: Suppression[] };
  a11y?: { ignore: Suppression[] };
  'broken-links'?: { ignore: Suppression[] };
  /** Each entry is `<rule>` or `<rule> <path glob>`; see `parsePerfPattern`. */
  perf?: { ignore: Suppression[] };
  /** Each entry is `<rule>` or `<rule> <glob>`; see `parseSecurityPattern`. */
  security?: { ignore: Suppression[] };
  /** Each entry is a CSS selector of the covering box or of the block whose content spills. */
  layout?: { ignore: Suppression[] };
  /** Each entry is a CSS selector of the element that holds the text or the loader. */
  content?: { ignore: Suppression[] };
  /** Each entry is a rule of `PAGE_BASICS_RULES`. */
  'page-basics'?: { ignore: Suppression[] };
  /** Each entry is a glob of `host/path`, without the scheme. */
  'outside-links'?: { ignore: Suppression[] };
  /** Each entry is a CSS selector of the control or of the element that holds focus. */
  keyboard?: { ignore: Suppression[] };
}
export interface Flow {
  id: string;
  steps: string[];
  expect?: string;
}
export type RedirectsTo = string | Record<string, string>;
/** The key of a `redirectsTo` map for a visit with no sign-in. */
export const SIGNED_OUT = 'none';
/** What `redirectsTo` expects of a visit with the sign-in `auth` (absent: signed out); undefined: nothing is expected. */
export function redirectTargetFor(redirectsTo: RedirectsTo | undefined, auth: string | undefined): string | undefined {
  if (redirectsTo === undefined || typeof redirectsTo === 'string') return redirectsTo;
  const key = auth ?? SIGNED_OUT;
  return Object.hasOwn(redirectsTo, key) ? redirectsTo[key] : undefined;
}
export interface SpecFrontmatter {
  route: string;
  url?: string;
  purpose: string;
  /** What the page does, in a few sentences (1 to 1000 characters). */
  summary?: string;
  /** How much a break here matters; absent reads as `normal`, the parser does not fill it in. */
  criticality?: Criticality;
  /** Free labels (at most 10, each `TAG_PATTERN`, none twice). */
  tags?: string[];
  auth?: string;
  /** Where this route is expected to send the visitor (D571): a path, a route pattern, or one of these per sign-in (`none`: signed out). */
  redirectsTo?: RedirectsTo;
  viewports?: number[];
  colorSchemes?: ColorScheme[];
  sources: string[];
  flows: Flow[];
  invariants: string[];
  /** The user's own wishes for the AI review and the judge of this page (D595). */
  review?: string | string[];
  checks: ChecksConfig;
  /** Per-route performance limits; a finding is raised when a measured value is over one (see `PerfBudgets`). */
  budgets?: PerfBudgets;
  status: SpecStatus;
  /** The day an AI refresh last changed this spec, and who read the pages (D330). */
  reviewed?: SpecReviewed;
}
export interface Spec {
  id: string;
  file: string;
  relFile: string;
  frontmatter: SpecFrontmatter;
  body: string;
  lines: Record<string, number>;
  /** YAML entries only: the 1-based line of the id key in `file`. */
  line?: number;
}

export type SuppressionKind = 'ignore' | 'allow';
export const CHECK_KEYS: Record<keyof ChecksConfig, SuppressionKind> = {
  overflow: 'ignore',
  'duplicate-requests': 'allow',
  console: 'ignore',
  'failed-requests': 'allow',
  a11y: 'ignore',
  'broken-links': 'ignore',
  perf: 'ignore',
  security: 'ignore',
  layout: 'ignore',
  content: 'ignore',
  'page-basics': 'ignore',
  'outside-links': 'ignore',
  keyboard: 'ignore',
};
export const CHECK_ID_LIST = Object.keys(CHECK_KEYS) as Array<keyof ChecksConfig>;

/** The order keys are written in: a `.md` frontmatter, a compact entry (`notes` comes last there). */
export const SPEC_KEY_ORDER = [
  'route',
  'url',
  'purpose',
  'summary',
  'criticality',
  'tags',
  'auth',
  'redirectsTo',
  'viewports',
  'colorSchemes',
  'sources',
  'flows',
  'invariants',
  'review',
  'checks',
  'budgets',
  'status',
  'reviewed',
] as const;
export const FRONTMATTER_KEYS = SPEC_KEY_ORDER;
export const REVIEWED_KEYS = ['at', 'model', 'harness'] as const;
/** The keys of an entry of a YAML spec file: the frontmatter keys and `notes`, which becomes the spec body. */
export const YAML_SPEC_KEYS = [...FRONTMATTER_KEYS, 'notes'] as const;
export const FLOW_KEYS = ['id', 'steps', 'expect'] as const;
export const SUPPRESSION_KEYS = ['pattern', 'reason'] as const;
/** Keys a check's config accepts besides its suppression list. */
export const CHECK_OPTION_KEYS: Partial<Record<keyof ChecksConfig, readonly string[]>> = { 'duplicate-requests': ['crossOrigin'] };

const SuppressionInput = z.union([
  z.string().min(1),
  z.object({ pattern: z.string().min(1), reason: z.string().optional() }),
]);
const suppression = SuppressionInput.transform((v): Suppression =>
  typeof v === 'string' ? { pattern: v } : v.reason === undefined ? { pattern: v.pattern } : { pattern: v.pattern, reason: v.reason },
);

const suppressionList = (kind: SuppressionKind) =>
  z.object({ [kind]: z.array(suppression).default([]) } as Record<SuppressionKind, z.ZodDefault<z.ZodArray<typeof suppression>>>);

const takesNoNth = (text: string): boolean => {
  const split = splitNth(text);
  return split !== null && split.nth === undefined;
};

export const FlowSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'flow id must match /^[a-z0-9][a-z0-9-]*$/'),
  steps: z
    .array(z.string().min(1).refine((step) => splitNth(step) !== null, 'nth is a whole number from 1 to 9999: end the step with (nth 2) for the second'))
    .min(1, 'a flow needs at least one step'),
  expect: z
    .string()
    .min(1)
    // nothing reads it there: an expectation that ends so would be taken for its words
    .refine(takesNoNth, '`expect` takes no (nth N): only a step says which of several it means')
    .optional(),
});

export const ChecksSchema = z.object({
  overflow: suppressionList('ignore').optional(),
  'duplicate-requests': z.object({ allow: z.array(suppression).default([]), crossOrigin: z.boolean().optional() }).optional(),
  console: suppressionList('ignore').optional(),
  'failed-requests': suppressionList('allow').optional(),
  a11y: suppressionList('ignore').optional(),
  'broken-links': suppressionList('ignore').optional(),
  perf: suppressionList('ignore').optional(),
  security: suppressionList('ignore').optional(),
  layout: suppressionList('ignore').optional(),
  content: suppressionList('ignore').optional(),
  'page-basics': suppressionList('ignore').optional(),
  'outside-links': suppressionList('ignore').optional(),
  keyboard: suppressionList('ignore').optional(),
});

export const BudgetsSchema = z.object({
  lcpMs: z.number().positive().optional(),
  cls: z.number().min(0).optional(),
  transferKb: z.number().positive().optional(),
  requests: z.number().int().min(1).optional(),
});

/** A route or url stays on the base origin: no leading "//", no backslash, no control character (as goto paths do). */
function pathString(name: string) {
  return z
    .string()
    .refine((v) => !v.startsWith('//'), `${name} must not start with "//"`)
    .refine((v) => !v.includes('\\'), `${name} must not contain a backslash`)
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), `${name} must not contain control characters`);
}

/** `YYYY-MM-DD` naming a day that exists (`2026-02-30` does not). */
function isCalendarDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

const TagsSchema = z
  .array(z.string().regex(TAG_PATTERN, `a tag is lowercase letters, digits and "-", 1 to 32 characters, starting with a letter or digit (${TAG_PATTERN})`))
  .max(MAX_TAGS, `at most ${MAX_TAGS} tags`)
  .superRefine((tags, ctx) => {
    const seen = new Set<string>();
    tags.forEach((tag, i) => {
      if (seen.has(tag)) ctx.addIssue({ code: 'custom', message: `tag "${tag}" is listed twice`, path: [i] });
      seen.add(tag);
    });
  });

export const ReviewedSchema = z.object({
  at: z.string().refine(isCalendarDate, 'not a date: write the day as YYYY-MM-DD'),
  model: z.string().max(MAX_REVIEWED_MODEL_CHARS, `at most ${MAX_REVIEWED_MODEL_CHARS} characters`).optional(),
  harness: z.string().max(MAX_REVIEWED_HARNESS_CHARS, `at most ${MAX_REVIEWED_HARNESS_CHARS} characters`).optional(),
});

/** The query of an address is not compared, so a target that holds one would promise what is not checked. */
const redirectTarget = pathString('redirectsTo')
  .refine((v) => v.startsWith('/'), 'redirectsTo must start with "/"')
  .refine((v) => !v.includes('?'), 'redirectsTo must not hold a query: it is not compared');

/** A union would report every bad value as one vague problem, so a path and a map are told apart by hand. */
const RedirectsToSchema = z.custom<RedirectsTo>().superRefine((value, ctx) => {
  const map = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (typeof value !== 'string' && !map) {
    ctx.addIssue({ code: 'custom', message: 'must be a path, a route pattern, or a map from an auth name (or none) to one of these' });
    return;
  }
  const targets: Array<[string[], unknown]> = map ? Object.entries(value).map(([key, to]) => [[key], to]) : [[[], value]];
  if (targets.length === 0) ctx.addIssue({ code: 'custom', message: 'a map needs at least one sign-in (an auth name, or none)' });
  for (const [path, target] of targets) {
    const problem = redirectTarget.safeParse(target).error?.issues[0];
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem.message, path });
  }
});

export const FrontmatterSchema = z.object({
  route: pathString('route').refine((v) => v.startsWith('/'), 'route must start with "/"'),
  url: pathString('url').refine((v) => v.startsWith('/'), 'url must start with "/" (path and query, relative to the path of baseURL)').optional(),
  purpose: z.string().min(1),
  summary: z.string().min(1, 'must not be empty').max(MAX_SUMMARY_CHARS, `at most ${MAX_SUMMARY_CHARS} characters`).optional(),
  criticality: z.enum(CRITICALITIES, { error: `must be one of ${CRITICALITIES.join(', ')}` }).optional(),
  tags: TagsSchema.optional(),
  auth: z.string().min(1).optional(),
  redirectsTo: RedirectsToSchema.optional(),
  viewports: z.array(z.number().int().min(200).max(4000)).min(1).optional(),
  colorSchemes: colorSchemesSchema.optional(),
  sources: z.array(z.string().min(1)).default([]),
  flows: z.array(FlowSchema).default([]),
  invariants: z.array(z.string().min(1)).default([]),
  review: InstructionsSchema.optional(),
  checks: ChecksSchema.default({}),
  budgets: BudgetsSchema.optional(),
  status: z.enum(['draft', 'approved']).default('draft'),
  reviewed: ReviewedSchema.optional(),
});
