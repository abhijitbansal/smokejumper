import { isDynamicRoute } from '@smokejumper/spec';
import { noSpecReason, planIsAll, planWords } from './new-routes';
import { gave, plural, runWords, words, type OutcomeOf, type Rule } from './rule';
import { narrowedBy } from './scope';
import { ext, ph } from './words';

/** From this many gating findings, a first run on an app that already exists is offered a baseline. */
export const MANY_FINDINGS = 5;

type Ran = OutcomeOf<'run' | 'crawl'>;

const crawlUrl = (o: Ran) => ext(o.url ?? '', 'url');

/** The new routes with no parameter in the path: the only ones a page can be drafted for (M8). */
const plainRoutesOf = (o: Ran): string[] => o.newRoutes.filter((route) => !isDynamicRoute(route));

/**
 * The rules of `run` and `crawl`, most useful first. A failing run says how to fix and compare, a passing one without specs offers
 * specs, a first run with many findings offers a baseline, and a run that stopped at a budget names what to cut.
 */
export const RUN_RULES: readonly Rule<'run' | 'crawl'>[] = [
  {
    id: 'run-baseline-first-run',
    // a baseline records what the whole project shows: not after a run that looked at less (a filter, a page cap, a sign-in), and not for another address (H6, H11)
    when: (o, c) => o.verdict === 'FAIL' && !o.earlierRun && o.gating >= MANY_FINDINGS && o.baselined === 0 && !o.anonymous && o.crawledOrigin === null && c.hasConfig && narrowedBy(c) === undefined,
    reason: (o) => `${o.gating} findings fail a first run; baseline them, so only new ones fail`,
    command: (o) => (o.command === 'crawl' ? words('baseline', '--crawl', crawlUrl(o)) : words('baseline')),
  },
  {
    id: 'run-fix-open-report',
    when: (o, c) => o.verdict === 'FAIL' && c.terminal,
    reason: (o) => `${plural(o.gating, 'finding fails', 'findings fail')} the run; the report has the fix for each`,
    command: (o) => runWords(o.runRef, 'report'),
  },
  {
    id: 'run-fix-read-report',
    when: (o, c) => o.verdict === 'FAIL' && !c.terminal,
    reason: (o) => `${plural(o.gating, 'finding fails', 'findings fail')} the run; the report named last has the fix for each`,
  },
  {
    id: 'run-incomplete-time',
    when: (o) => o.verdict === 'INCOMPLETE' && o.skippedPasses > 0,
    reason: (o) => `${plural(o.skippedPasses, 'page pass was', 'page passes were')} skipped, because budget.maxMinutes ran out; run less each time`,
    // the person already narrowed the run the way the command would: the reason stays, a command that repeats it does not (H14)
    command: (o, c) => {
      if (o.command === 'crawl') return gave(c, '--max-pages') ? undefined : words('crawl', crawlUrl(o), '--max-pages', ph('n'));
      // `--ci` picks its specs by the change itself, and `--scope all` beside `--changed` is refused
      if (c.hasGit && !gave(c, '--changed') && !gave(c, '--ci')) return words('run', '--changed', '--base', ph('ref'));
      return gave(c, '--spec') ? undefined : words('run', '--spec', ph('glob'));
    },
  },
  {
    id: 'run-incomplete-spend',
    when: (o, c) => o.command === 'run' && o.verdict === 'INCOMPLETE' && o.budgetExhausted && o.skippedPasses === 0 && o.flowsSkipped === 0 && !gave(c, '--no-model') && !gave(c, '--ai'),
    reason: () => 'a budget ran out (budget.maxUsdPerRun or budget.maxMinutes); run with no model calls',
    command: () => words('run', '--no-model'),
  },
  {
    // with no model a flow replays only from the action cache: a flow that did not run may have none, and would be skipped again (L4)
    id: 'run-incomplete-flows',
    when: (o) => o.command === 'run' && o.verdict === 'INCOMPLETE' && o.budgetExhausted && o.skippedPasses === 0 && o.flowsSkipped > 0,
    reason: (o) => `${plural(o.flowsSkipped, 'flow was', 'flows were')} skipped, because a budget ran out; raise budget.maxUsdPerRun or budget.maxMinutes`,
  },
  {
    id: 'run-incomplete-report',
    when: (o, c) => o.verdict === 'INCOMPLETE' && c.terminal,
    reason: () => 'the report says what the run could not check',
    command: (o) => runWords(o.runRef, 'report'),
  },
  {
    id: 'run-pass-no-specs',
    // `specs` is how many the project held before the run: a run that wrote drafts for new routes has some now (H8)
    when: (o, c) => o.verdict === 'PASS' && !o.anonymous && c.hasConfig && o.specs === 0 && o.drafts === 0,
    reason: () => 'no specs yet; draft some for the pages found',
    command: () => words('plan', '--all'),
  },
  {
    id: 'run-compare-changed',
    when: (o) => o.verdict !== null && o.earlierRun && o.changedSince > 0,
    reason: (o) => `${plural(o.changedSince, 'finding is', 'findings are')} new, fixed or failing only now`,
    command: () => words('compare'),
  },
  {
    id: 'run-drafts-review',
    when: (o) => o.drafts > 0,
    reason: (o) => `${plural(o.drafts, 'draft spec was', 'draft specs were')} written for new routes; check the text, then set status to approved`,
  },
  {
    id: 'run-new-routes',
    when: (o, c) => o.drafts === 0 && o.newRoutes.length > 0 && !o.anonymous && c.hasConfig,
    reason: (o) => noSpecReason(plainRoutesOf(o).length, o.newRoutes.length - plainRoutesOf(o).length, planIsAll(plainRoutesOf(o).length, plainRoutesOf(o)[0])),
    command: (o) => planWords(plainRoutesOf(o).length, plainRoutesOf(o)[0]),
  },
  {
    id: 'run-pass-changed',
    when: (o, c) => o.command === 'run' && o.verdict === 'PASS' && !o.anonymous && c.hasConfig && c.hasGit && (o.specs ?? 0) > 0 && !gave(c, '--changed') && !gave(c, '--ci'),
    reason: () => 'on a pull request, run only the specs its diff touches',
    command: () => words('run', '--changed', '--base', ph('ref')),
  },
  {
    id: 'run-crawl-make-config',
    // not after a stopped lookup: a config is there, and `init` would make a second one in this folder (R5)
    when: (o, c) => o.command === 'crawl' && o.verdict !== null && !c.hasConfig && c.configStopped !== true,
    reason: () => 'to keep specs, a baseline and the history of runs for this app, make a config',
    command: () => words('init'),
  },
];

type Baselined = OutcomeOf<'baseline'>;

export const BASELINE_RULES: readonly Rule<'baseline'>[] = [
  {
    id: 'baseline-commit',
    when: (o: Baselined) => o.code === 0 && (o.entries ?? 0) > 0,
    reason: (o: Baselined) => `${plural(o.entries ?? 0, 'finding is', 'findings are')} out of the gate now; commit the baseline file`,
  },
  {
    id: 'baseline-check',
    when: (o: Baselined) => o.code === 0 && o.entries !== null,
    reason: () => 'check that only new findings fail now',
    // a crawl of another address reads the baseline only with `--project`, which the person gave to `baseline` and so is repeated here
    command: (o: Baselined) => (o.via === 'crawl' ? words('crawl', ext(o.url ?? '', 'url'), ...(o.crawledOrigin === null ? [] : ['--project'])) : words('run')),
  },
  {
    id: 'baseline-incomplete',
    when: (o: Baselined, c) => o.code === 3 && c.terminal,
    reason: () => 'no baseline was written, because the run was incomplete; the report says why',
    command: (o: Baselined) => runWords(o.runRef, 'report'),
  },
];
