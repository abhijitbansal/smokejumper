import { z } from 'zod';
import type { PerfBudgets } from './perf';

export type SpecStatus = 'draft' | 'approved';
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
}
export interface Flow {
  id: string;
  steps: string[];
  expect?: string;
}
export interface SpecFrontmatter {
  route: string;
  url?: string;
  purpose: string;
  auth?: string;
  viewports?: number[];
  sources: string[];
  flows: Flow[];
  invariants: string[];
  checks: ChecksConfig;
  /** Per-route performance limits; a finding is raised when a measured value is over one (see `PerfBudgets`). */
  budgets?: PerfBudgets;
  status: SpecStatus;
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
};
export const CHECK_ID_LIST = Object.keys(CHECK_KEYS) as Array<keyof ChecksConfig>;

export const FRONTMATTER_KEYS = [
  'route',
  'url',
  'purpose',
  'auth',
  'viewports',
  'sources',
  'flows',
  'invariants',
  'checks',
  'budgets',
  'status',
] as const;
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

export const FlowSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'flow id must match /^[a-z0-9][a-z0-9-]*$/'),
  steps: z.array(z.string().min(1)).min(1, 'a flow needs at least one step'),
  expect: z.string().min(1).optional(),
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

export const FrontmatterSchema = z.object({
  route: pathString('route').refine((v) => v.startsWith('/'), 'route must start with "/"'),
  url: pathString('url').refine((v) => v.startsWith('/'), 'url must start with "/" (path and query, relative to the path of baseURL)').optional(),
  purpose: z.string().min(1),
  auth: z.string().min(1).optional(),
  viewports: z.array(z.number().int().min(200).max(4000)).min(1).optional(),
  sources: z.array(z.string().min(1)).default([]),
  flows: z.array(FlowSchema).default([]),
  invariants: z.array(z.string().min(1)).default([]),
  checks: ChecksSchema.default({}),
  budgets: BudgetsSchema.optional(),
  status: z.enum(['draft', 'approved']).default('draft'),
});
