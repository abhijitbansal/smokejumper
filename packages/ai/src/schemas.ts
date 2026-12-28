import type { Flow } from '@smokejumper/spec';
import type { Page } from 'playwright';
import { z } from 'zod';

/**
 * The closed vocabulary between the model, the rule parser, the action cache and the flow executor
 * (D35): locators, actions and assertions are strict objects in closed unions, so nothing can
 * smuggle in an option, a script or another origin. Model-output wrappers (planner, resolver, judge)
 * drop unknown commentary keys instead, so a chatty but correct answer does not cost a retry.
 */

// ARIA widget, landmark and structure roles the resolver may target; each one is accepted by
// Playwright's getByRole (checked at compile time below).
export const LOCATOR_ROLES = [
  'alert', 'alertdialog', 'article', 'banner', 'button', 'cell', 'checkbox', 'columnheader', 'combobox',
  'complementary', 'contentinfo', 'dialog', 'document', 'form', 'grid', 'gridcell', 'group', 'heading',
  'img', 'link', 'list', 'listbox', 'listitem', 'main', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'navigation', 'option', 'paragraph', 'progressbar', 'radio', 'radiogroup', 'region',
  'row', 'rowgroup', 'rowheader', 'search', 'searchbox', 'slider', 'spinbutton', 'status', 'switch', 'tab',
  'table', 'tablist', 'tabpanel', 'textbox', 'toolbar', 'tooltip', 'tree', 'treeitem',
] as const;
export type LocatorRole = (typeof LOCATOR_ROLES)[number];
type Assert<T extends true> = T;
type PlaywrightRole = Parameters<Page['getByRole']>[0];
/** Fails to compile if a role above is not one Playwright's getByRole accepts. */
type _RolesFitPlaywright = Assert<[LocatorRole] extends [PlaywrightRole] ? true : false>;

/** `nth` (from 1): which of the visible matches of a name is meant, in page order. */
export type Locator =
  | { role: LocatorRole; name: string; exact?: boolean; nth?: number }
  | { label: string; exact?: boolean; nth?: number }
  | { placeholder: string; exact?: boolean; nth?: number }
  | { testId: string }
  | { text: string; exact?: boolean; nth?: number }
  | { css: string };

export const ACTION_KINDS = ['click', 'fill', 'select', 'check', 'uncheck', 'press', 'goto', 'wait'] as const;
export type Action =
  | { kind: 'click'; target: Locator }
  | { kind: 'fill'; target: Locator; value: string }
  | { kind: 'select'; target: Locator; value: string }
  | { kind: 'check'; target: Locator }
  | { kind: 'uncheck'; target: Locator }
  | { kind: 'press'; key: string; target?: Locator }
  | { kind: 'goto'; path: string } // a same-origin path: starts with "/", never another origin
  | { kind: 'wait'; ms: number }; // integer, 0..5000

export const ASSERTION_KINDS = ['visible', 'text', 'url'] as const;
export type Assertion =
  | { kind: 'visible'; target: Locator }
  | { kind: 'text'; target: Locator; contains: string }
  /** `anchored`: the pattern must start at the beginning of the path ("goes to /cart"); absent means it may start anywhere in it ("URL contains /cart"). The hash is compared only for a pattern with a "#" (`urlAssertionHolds`). */
  | { kind: 'url'; pathIncludes: string; anchored?: true };

const LOCATOR_KEYS = ['role', 'label', 'placeholder', 'testId', 'text', 'css'] as const;
const nonEmpty = (max: number) => z.string().min(1).max(max);
const nth = z.int().min(1).optional();

type RawIssue = { code?: string; input?: unknown; errors?: ReadonlyArray<ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>> };

/** Names the part of a locator that is wrong, so a retry can fix it (zod's union default is "Invalid input"). */
function locatorError(issue: RawIssue): string | undefined {
  if (issue.code !== 'invalid_union') return undefined;
  const input = issue.input;
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    const present = LOCATOR_KEYS.filter((k) => Object.hasOwn(input, k));
    if (present.length > 1) return `a locator uses exactly one of ${LOCATOR_KEYS.join(', ')} (got ${present.join(', ')})`;
    if (present.length === 1) {
      const key = present[0] as (typeof LOCATOR_KEYS)[number];
      const first = issue.errors?.[LOCATOR_KEYS.indexOf(key)]?.[0];
      if (first) return `${key} locator: ${first.path.length > 0 ? `${first.path.map(String).join('.')}: ` : ''}${first.message}`;
    }
  }
  return 'a locator is one of {role, name, exact?}, {label}, {placeholder}, {testId}, {text} or {css}';
}

const kindError = (kinds: readonly string[]) => (issue: RawIssue) =>
  issue.code === 'invalid_union' ? `kind must be one of ${kinds.join(', ')}` : undefined;

// The branch order must match LOCATOR_KEYS (locatorError reads the branch errors by index).
export const LocatorSchema = z.union(
  [
    z.strictObject({ role: z.enum(LOCATOR_ROLES), name: nonEmpty(200), exact: z.boolean().optional(), nth }),
    z.strictObject({ label: nonEmpty(200), exact: z.boolean().optional(), nth }),
    z.strictObject({ placeholder: nonEmpty(200), exact: z.boolean().optional(), nth }),
    z.strictObject({ testId: nonEmpty(200) }),
    z.strictObject({ text: nonEmpty(200), exact: z.boolean().optional(), nth }),
    z.strictObject({ css: nonEmpty(500) }),
  ],
  { error: locatorError },
) satisfies z.ZodType<Locator>;

/**
 * A goto path stays on the app's origin: it starts with "/" but not "//", and has no "://",
 * backslash or control character (URL parsers drop tabs and newlines and read "\" as "/", so
 * "/\t/evil.example" or "/\\evil.example" would otherwise become "//evil.example").
 */
const GotoPathSchema = z
  .string()
  .max(2000)
  .refine((p) => p.startsWith('/'), 'goto path must start with "/"')
  .refine((p) => !p.startsWith('//'), 'goto path must not start with "//"')
  .refine((p) => !p.includes('://'), 'goto path must not contain "://"')
  .refine((p) => !p.includes('\\'), 'goto path must not contain a backslash')
  .refine((p) => !/[\u0000-\u001f\u007f]/.test(p), 'goto path must not contain control characters');

export const ActionSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('click'), target: LocatorSchema }),
    z.strictObject({ kind: z.literal('fill'), target: LocatorSchema, value: z.string().max(2000) }),
    z.strictObject({ kind: z.literal('select'), target: LocatorSchema, value: z.string().max(2000) }),
    z.strictObject({ kind: z.literal('check'), target: LocatorSchema }),
    z.strictObject({ kind: z.literal('uncheck'), target: LocatorSchema }),
    z.strictObject({ kind: z.literal('press'), key: nonEmpty(40), target: LocatorSchema.optional() }),
    z.strictObject({ kind: z.literal('goto'), path: GotoPathSchema }),
    z.strictObject({ kind: z.literal('wait'), ms: z.int().min(0).max(5000) }),
  ],
  { error: kindError(ACTION_KINDS) },
) satisfies z.ZodType<Action>;

export const AssertionSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('visible'), target: LocatorSchema }),
    z.strictObject({ kind: z.literal('text'), target: LocatorSchema, contains: nonEmpty(500) }),
    z.strictObject({ kind: z.literal('url'), pathIncludes: nonEmpty(500), anchored: z.literal(true).optional() }),
  ],
  { error: kindError(ASSERTION_KINDS) },
) satisfies z.ZodType<Assertion>;

// ---------------------------------------------------------------------------------------------
// Action cache files (`.smokejumper/cache/<specId>.json`): committed, so they are validated strictly.

export interface CacheEntry {
  key: string;
  flowId: string;
  stepIndex: number;
  stepText: string;
  kind: 'step' | 'expect';
  actions?: Action[];
  assertions?: Assertion[];
  domFingerprint?: string;
  resolvedBy: 'rules' | 'model';
  model?: string;
  updatedAt: string;
  healedFrom?: Action[];
}
export interface CacheFile {
  version: 1;
  specId: string;
  route: string;
  entries: Record<string, CacheEntry>;
}

const FLOW_ID = /^[a-z0-9][a-z0-9-]*$/;
const FLOW_ID_MESSAGE = 'flow id must match /^[a-z0-9][a-z0-9-]*$/';

export const CacheEntrySchema = z
  .strictObject({
    key: z.string().regex(/^[0-9a-f]{16}$/, 'cache key must be 16 lowercase hex characters'),
    flowId: z.string().regex(FLOW_ID, FLOW_ID_MESSAGE),
    stepIndex: z.int().min(0),
    stepText: z.string().min(1),
    kind: z.enum(['step', 'expect']),
    actions: z.array(ActionSchema).min(1).optional(),
    assertions: z.array(AssertionSchema).min(1).optional(),
    domFingerprint: z.string().min(1).optional(),
    resolvedBy: z.enum(['rules', 'model']),
    model: z.string().min(1).optional(),
    updatedAt: z.string().min(1),
    healedFrom: z.array(ActionSchema).min(1).optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.kind === 'step') {
      if (!entry.actions) ctx.addIssue({ code: 'custom', path: ['actions'], message: 'a step entry needs at least one action' });
      if (entry.assertions) ctx.addIssue({ code: 'custom', path: ['assertions'], message: 'a step entry has actions, not assertions' });
      return;
    }
    if (!entry.assertions) ctx.addIssue({ code: 'custom', path: ['assertions'], message: 'an expect entry needs at least one assertion' });
    if (entry.actions) ctx.addIssue({ code: 'custom', path: ['actions'], message: 'an expect entry has assertions, not actions' });
    if (entry.healedFrom) {
      ctx.addIssue({ code: 'custom', path: ['healedFrom'], message: 'assertions never heal (D34): an expect entry has no healedFrom' });
    }
  }) satisfies z.ZodType<CacheEntry>;

export const CacheFileSchema = z
  .strictObject({
    version: z.literal(1),
    specId: z.string().min(1),
    route: z.string().regex(/^\//, 'route must start with "/"'),
    entries: z.record(z.string(), CacheEntrySchema),
  })
  .superRefine((file, ctx) => {
    for (const [recordKey, entry] of Object.entries(file.entries)) {
      if (entry.key !== recordKey) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', recordKey, 'key'],
          message: `entry key "${entry.key}" does not match its record key "${recordKey}"`,
        });
      }
    }
  }) satisfies z.ZodType<CacheFile>;

// ---------------------------------------------------------------------------------------------
// Model outputs. Each is the only valid answer for its prompt (see prompts/*.ts).

/** The limits of a drafted spec's text. The planner's output and a spec refresh's update (and the pack that tells a model of them) share these. */
export const PLANNER_LIMITS = { purposeChars: 300, flows: 5, steps: 12, textChars: 300, invariants: 8 } as const;

export const PlannerFlowSchema = z
  .object({
    id: z.string().regex(FLOW_ID, FLOW_ID_MESSAGE),
    steps: z.array(nonEmpty(PLANNER_LIMITS.textChars)).min(1).max(PLANNER_LIMITS.steps),
    expect: nonEmpty(PLANNER_LIMITS.textChars).nullish(), // models often write null for "none"
  })
  .transform(({ expect, ...flow }): Flow => (expect == null ? flow : { ...flow, expect }));

/** The second and later uses of a flow id, in order. The planner's rule, shared with the spec refresh (a member schema cannot hold it). */
export function duplicateFlowIds(flows: ReadonlyArray<{ id: string }>): Array<{ index: number; id: string }> {
  const seen = new Set<string>();
  const duplicates: Array<{ index: number; id: string }> = [];
  flows.forEach((flow, index) => {
    if (seen.has(flow.id)) duplicates.push({ index, id: flow.id });
    seen.add(flow.id);
  });
  return duplicates;
}

export const PlannerOutputSchema = z
  .object({
    purpose: nonEmpty(PLANNER_LIMITS.purposeChars),
    flows: z.array(PlannerFlowSchema).max(PLANNER_LIMITS.flows).default([]),
    invariants: z.array(nonEmpty(PLANNER_LIMITS.textChars)).max(PLANNER_LIMITS.invariants).default([]),
  })
  .superRefine((out, ctx) => {
    for (const { index, id } of duplicateFlowIds(out.flows)) {
      ctx.addIssue({ code: 'custom', path: ['flows', index, 'id'], message: `duplicate flow id "${id}"` });
    }
  }) satisfies z.ZodType<{ purpose: string; flows: Flow[]; invariants: string[] }>;
export type PlannerOutput = z.infer<typeof PlannerOutputSchema>;

/** A model never says which of several elements is meant (D437): `nth` comes from the step alone (D6xx). */
const withoutNth = (item: object): boolean => !('target' in item && typeof item.target === 'object' && item.target !== null && 'nth' in item.target);
const NO_NTH = 'a target has no nth';

export const ResolverStepOutputSchema = z.object({ actions: z.array(ActionSchema.refine(withoutNth, NO_NTH)).min(1).max(8) });
export type ResolverStepOutput = z.infer<typeof ResolverStepOutputSchema>;

export const ResolverExpectOutputSchema = z.object({ assertions: z.array(AssertionSchema.refine(withoutNth, NO_NTH)).min(1).max(4) });
export type ResolverExpectOutput = z.infer<typeof ResolverExpectOutputSchema>;

export const JudgeVerdictSchema = z.object({
  index: z.int().min(0),
  verdict: z.enum(['pass', 'fail', 'unsure']),
  reason: nonEmpty(500),
  evidence: z.string().max(500).default(''),
});
export const JudgeOutputSchema = z.object({ verdicts: z.array(JudgeVerdictSchema) });
export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;
export type JudgeOutput = z.infer<typeof JudgeOutputSchema>;
