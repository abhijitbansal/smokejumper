import type { PerfRuleId, SecurityRuleId } from '@smokejumper/spec';
import type { FindingSource } from '@smokejumper/core';
import type { FindingRec } from './record';

/**
 * Whether a finding is about a page as a whole, or about a thing on it (a request, an element, a link, a cookie, a message).
 *
 * The target of a finding decides its group key, and a rule whose target names no thing has one group key for every page: the
 * slow pages of a site are one problem of the Findings tab. That is the problem the comparison counts, but "this fails the run now,
 * and did not then" is a fact about each page: a page that newly fails is news, though another page failed then. A finding about a
 * thing is the same defect on any page (the one request, the one missing header), so it is judged for the whole problem.
 *
 * The tables are `Record`s over every id, so a rule or a source that is added does not compile until it is classified; a test runs
 * the real audits over two pages and holds each `true` to a target that is the same on both (`compare-scope.test.ts`).
 */
const PERF: Readonly<Record<PerfRuleId, boolean>> = {
  'oversized-image': false,
  'uncompressed-text': false,
  'no-cache-static': false,
  'large-js': false,
  'heavy-page': true,
  'slow-api': false,
  'render-blocking': false,
  'lazy-offscreen': false,
  'unused-js': false,
  'slow-load': true,
  'slow-request': false,
  'budget-lcp': true,
  'budget-cls': true,
  'budget-transfer': true,
  'budget-requests': true,
};

/** Each target of the security check names a header, a cookie, a host or a kind of secret: a thing, and one fix for the whole site. */
const SECURITY: Readonly<Record<SecurityRuleId, boolean>> = {
  'secret-in-url': false,
  'secret-in-page': false,
  'mixed-content': false,
  'cookie-flags': false,
  'missing-headers': false,
  'open-cors': false,
  'server-disclosure': false,
};

const NAMES_A_THING = (): boolean => false;

/**
 * The axe rules that the a11y check runs and whose selector matches one element that a document has once: the document element, the
 * body or a meta tag of its head. Its target is `<rule> <selector>`, the same on every page, so the page as a whole is the thing. Every
 * other rule of axe has a selector of many elements, and its target names the element. A test holds this set to the rules of axe.
 * `frame-focusable-content` is not here: its selector is `html`, but axe matches it only in a child frame, where the target names the frame.
 */
const DOCUMENT_RULES: ReadonlySet<string> = new Set([
  'aria-hidden-body',
  'bypass',
  'css-orientation-lock',
  'document-title',
  'html-has-lang',
  'html-lang-valid',
  'html-xml-lang-mismatch',
  'landmark-one-main',
  'meta-refresh',
  'meta-viewport',
  'meta-viewport-large',
  'page-has-heading-one',
]);

/** By source: perf, security and a11y say it by rule; every other check names a thing in its target, and `flow` and `page` have the route in their group key. */
const BY_SOURCE: Readonly<Record<FindingSource, (rule: string | null) => boolean>> = {
  perf: (rule) => rule !== null && PERF[rule as PerfRuleId] === true,
  security: (rule) => rule !== null && SECURITY[rule as SecurityRuleId] === true,
  overflow: NAMES_A_THING,
  layout: NAMES_A_THING,
  content: NAMES_A_THING,
  // a lack is the page's, the same target on every page; a repeated title names the title
  'page-basics': (rule) => rule !== null && rule !== 'repeated-title',
  'outside-links': NAMES_A_THING,
  keyboard: NAMES_A_THING,
  'duplicate-requests': NAMES_A_THING,
  console: NAMES_A_THING,
  'failed-requests': NAMES_A_THING,
  a11y: (rule) => rule !== null && DOCUMENT_RULES.has(rule),
  'broken-links': NAMES_A_THING,
  vitals: NAMES_A_THING,
  flow: NAMES_A_THING,
  page: NAMES_A_THING,
};

/** A rule this version does not know (a report of another version) is taken to name a thing, which is the stricter judgement. */
export function isAboutPageAsWhole(f: Pick<FindingRec, 'source' | 'rule'>): boolean {
  const decide = (BY_SOURCE as Readonly<Record<string, ((rule: string | null) => boolean) | undefined>>)[f.source];
  return decide === undefined ? false : decide(f.rule);
}

/** The ids the tables classify, for a test to hold them to the ids of the audits. */
export const CLASSIFIED = { perf: Object.keys(PERF), security: Object.keys(SECURITY), a11y: [...DOCUMENT_RULES], sources: Object.keys(BY_SOURCE) } as const;
