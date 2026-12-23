import { noSpecReason, planIsAll, planWords } from './new-routes';
import { gave, givenValue, plural, runWords, words, type Rule } from './rule';
import { ext, ph } from './words';

export const IMPACT_RULES: readonly Rule<'impact'>[] = [
  {
    id: 'impact-run-changed',
    when: (o) => (o.affected ?? 0) > 0,
    // `run --changed` has no `--no-working-tree` and counts uncommitted changes, so after the person left them out it would run other specs: the reason stays, the command does not (H9)
    reason: (o, c) =>
      gave(c, '--no-working-tree')
        ? `${plural(o.affected ?? 0, 'spec is', 'specs are')} affected by this diff; run --changed would also count uncommitted changes`
        : `${plural(o.affected ?? 0, 'spec is', 'specs are')} affected by this diff; run only those`,
    command: (_o, c) => {
      if (gave(c, '--no-working-tree')) return undefined;
      const head = givenValue(c, '--head');
      return words('run', '--changed', '--base', ext(givenValue(c, '--base') ?? '', 'ref'), ...(head === undefined ? [] : ['--head', ext(head, 'ref')]));
    },
  },
  {
    id: 'impact-new-routes',
    when: (o) => o.newRoutes > 0,
    reason: (o) => noSpecReason(o.newRoutes - o.newDynamic, o.newDynamic, planIsAll(o.newRoutes - o.newDynamic, undefined)),
    command: (o) => planWords(o.newRoutes - o.newDynamic, undefined),
  },
];

export const ROUTES_RULES: readonly Rule<'routes'>[] = [
  {
    id: 'routes-plan',
    when: (o) => (o.withoutSpec ?? 0) > 0,
    reason: (o) => `${plural(o.withoutSpec ?? 0, 'route has', 'routes have')} no spec`,
    command: () => words('plan', '--all'),
  },
  {
    id: 'routes-crawl',
    when: (o, c) => o.routes === 0 && !gave(c, '--crawl'),
    reason: () => 'no routes in the files; crawl the app for linked pages',
    command: () => words('routes', '--crawl'),
  },
  {
    id: 'routes-run',
    when: (o) => (o.routes ?? 0) > 0 && o.withoutSpec === 0,
    reason: () => 'every route has a spec; run them',
    command: () => words('run'),
  },
];

export const RUNS_RULES: readonly Rule<'runs'>[] = [
  {
    id: 'runs-none',
    when: (o) => o.runs === 0 && o.unreadable === 0,
    reason: () => 'no runs yet; crawl your app',
    command: () => words('crawl', ph('url')),
  },
  {
    id: 'runs-report',
    when: (o, c) => o.latestReport !== null && c.terminal,
    reason: () => 'open the latest report',
    command: (o) => runWords(o.latestReport, 'report'),
  },
  {
    id: 'runs-compare',
    when: (o) => o.comparable,
    reason: () => 'see what changed between the last two runs',
    command: () => words('compare'),
  },
];

const AI_REVIEW_IS_YOURS = 'the pack is for your agent to review with; that sends pages to a model, so it is your call';

export const REVIEW_RULES: readonly Rule<'review'>[] = [
  {
    id: 'review-ai-pack',
    when: (o) => o.mode === 'pack',
    reason: () => AI_REVIEW_IS_YOURS,
  },
  {
    id: 'review-report',
    when: (o, c) => (o.mode === 'ingest' || o.mode === 'not-run') && c.terminal,
    reason: () => 'the review is in the report',
    command: (o) => runWords(o.runRef, 'report'),
  },
  {
    id: 'review-proposals',
    when: (o) => o.mode === 'ingest' && o.specUpdates > 0,
    reason: () => 'the review may propose spec edits',
    command: (o) => runWords(o.runRef, 'spec', 'proposals'),
  },
];

export const ANALYZE_RULES: readonly Rule<'analyze'>[] = [
  {
    id: 'analyze-ai-pack',
    when: (o) => o.mode === 'pack',
    reason: () => 'the pack is for your agent to read; that sends data to a model, so it is your call',
  },
  {
    id: 'analyze-report',
    when: (o, c) => (o.mode === 'print' || o.mode === 'ingest') && c.terminal,
    reason: () => 'the findings are in the report',
    command: (o) => runWords(o.runRef, 'report'),
  },
];

export const COMPARE_RULES: readonly Rule<'compare'>[] = [
  {
    id: 'compare-report',
    when: (o, c) => o.persisted && c.terminal,
    reason: () => 'the report now opens on this comparison',
    command: (o) => runWords(o.runRef, 'report'),
  },
  {
    id: 'compare-history',
    when: (o) => o.runRef !== null && o.withRef !== null,
    reason: () => 'see the trend over more runs',
    command: () => words('history'),
  },
];

export const HISTORY_RULES: readonly Rule<'history'>[] = [
  {
    id: 'history-route',
    when: (o) => (o.runs ?? 0) > 1 && !o.route,
    reason: () => 'LCP, CLS and transfer of one route, run by run',
    command: () => words('history', '--route', ph('route')),
  },
  {
    id: 'history-compare',
    when: (o) => (o.runs ?? 0) > 1,
    reason: () => 'see what changed between two of these runs',
    command: () => words('compare'),
  },
];
