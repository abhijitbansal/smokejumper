import { z } from 'zod';
import { BLANKET_REASON, isBlanketGlob, isBlanketSelector, matchesNearlyEveryRoute, probeTexts, textPatternProblem, TOO_SLOW } from './patterns';

/**
 * The checks whose findings a project may ignore (D413). `page` is not one of them: it says that a page did not load, so nothing
 * on it was checked. A page to leave out goes in `exclude`.
 */
export const IGNORABLE_CHECKS = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links', 'vitals', 'perf', 'security', 'layout', 'content', 'page-basics', 'outside-links', 'keyboard', 'flow'] as const;
export type IgnorableCheck = (typeof IGNORABLE_CHECKS)[number];

/** One entry of the config's `ignore`. It names a check, a reason, and at least one of a rule, a route and a text, so it never switches a check off. */
export interface IgnoreRule {
  check: IgnorableCheck;
  /** the rule id of the finding, such as `color-contrast` or `slow-request` */
  rule?: string;
  /** a path glob of routes, such as `/admin/**` */
  route?: string;
  /** part of the finding's selector, request or message, or `/a regular expression/` */
  match?: string;
  reason: string;
}

export const MAX_IGNORE_REASON = 200;
const MAX_IGNORE_RULES = 200;

const NARROW = 'needs at least one of rule, route and match, so that it does not switch the whole check off';

const NEARLY_EVERY_TEXT = `matches nearly every text the checks report; ${BLANKET_REASON}`;

function matchProblem(match: string): string | null {
  if (isBlanketSelector(match)) return NARROW;
  const problem = textPatternProblem(match);
  if (problem !== null) return problem;
  const probe = probeTexts(match);
  return probe === 'too-slow' ? TOO_SLOW : probe === 'nearly-every' ? NEARLY_EVERY_TEXT : null;
}

function narrowProblem(entry: { rule?: string; route?: string; match?: string }): { key?: string; message: string } | null {
  const { rule, route, match } = entry;
  if (rule === '*') return { key: 'rule', message: NARROW };
  if (route !== undefined && isBlanketGlob(route)) return { key: 'route', message: `"${route}" is every route; ${NARROW}` };
  if (route !== undefined && matchesNearlyEveryRoute(route)) return { key: 'route', message: `"${route}" matches nearly every route; ${NARROW}` };
  if (route !== undefined && !route.startsWith('/')) return { key: 'route', message: 'must be a path glob that starts with /' };
  if (match !== undefined) {
    const problem = matchProblem(match);
    if (problem !== null) return { key: 'match', message: problem };
  }
  return rule === undefined && route === undefined && match === undefined ? { message: NARROW } : null;
}

const ignoreRule = z
  .object({
    check: z.enum(IGNORABLE_CHECKS, { error: `must be one of ${IGNORABLE_CHECKS.join(', ')} (a page that did not load cannot be ignored; leave it out with exclude)` }),
    rule: z.string().min(1).optional(),
    route: z.string().min(1).optional(),
    match: z.string().min(1).optional(),
    reason: z
      .string({ error: 'must say why, in one line' })
      .max(MAX_IGNORE_REASON)
      .refine((v) => v.trim() !== '' && !/[\r\n]/.test(v), 'must say why, in one line'),
  })
  .strict();

// The first entry with a problem ends the check: a config error names one only, and every expression that is too slow costs the whole
// time limit, so trying all the others would hold the command for most of a minute
export const ignoreSchema = z
  .array(ignoreRule)
  .max(MAX_IGNORE_RULES)
  .superRefine((entries, ctx) => {
    for (const [index, entry] of entries.entries()) {
      const problem = narrowProblem(entry);
      if (problem === null) continue;
      ctx.addIssue({ code: 'custom', path: problem.key === undefined ? [index] : [index, problem.key], message: problem.message });
      return;
    }
  });
