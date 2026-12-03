import { z } from 'zod';

export type SpecStatus = 'draft' | 'approved';
export interface Suppression {
  pattern: string;
  reason?: string;
}
export interface ChecksConfig {
  overflow?: { ignore: Suppression[] };
  'duplicate-requests'?: { allow: Suppression[] };
  console?: { ignore: Suppression[] };
  'failed-requests'?: { allow: Suppression[] };
  a11y?: { ignore: Suppression[] };
  'broken-links'?: { ignore: Suppression[] };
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
  status: SpecStatus;
}
export interface Spec {
  id: string;
  file: string;
  relFile: string;
  frontmatter: SpecFrontmatter;
  body: string;
  lines: Record<string, number>;
}

export type SuppressionKind = 'ignore' | 'allow';
export const CHECK_KEYS: Record<keyof ChecksConfig, SuppressionKind> = {
  overflow: 'ignore',
  'duplicate-requests': 'allow',
  console: 'ignore',
  'failed-requests': 'allow',
  a11y: 'ignore',
  'broken-links': 'ignore',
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
  'status',
] as const;
export const FLOW_KEYS = ['id', 'steps', 'expect'] as const;
export const SUPPRESSION_KEYS = ['pattern', 'reason'] as const;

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
  'duplicate-requests': suppressionList('allow').optional(),
  console: suppressionList('ignore').optional(),
  'failed-requests': suppressionList('allow').optional(),
  a11y: suppressionList('ignore').optional(),
  'broken-links': suppressionList('ignore').optional(),
});

export const FrontmatterSchema = z.object({
  route: z.string().regex(/^\//, 'route must start with "/"'),
  url: z.string().regex(/^\//, 'url must start with "/" (path and query, relative to baseURL)').optional(),
  purpose: z.string().min(1),
  auth: z.string().min(1).optional(),
  viewports: z.array(z.number().int().min(200).max(4000)).min(1).optional(),
  sources: z.array(z.string().min(1)).default([]),
  flows: z.array(FlowSchema).default([]),
  invariants: z.array(z.string().min(1)).default([]),
  checks: ChecksSchema.default({}),
  status: z.enum(['draft', 'approved']).default('draft'),
});
