/** The rules of the `page-basics` check, in report order; a spec's `checks.page-basics.ignore` names one. */
export const PAGE_BASICS_RULES = ['missing-title', 'repeated-title', 'missing-description', 'missing-lang', 'missing-icon', 'missing-link-preview'] as const;
export type PageBasicsRuleId = (typeof PAGE_BASICS_RULES)[number];
