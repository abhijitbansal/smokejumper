/**
 * The words of the Compare tab, of the trends on the Performance tab and of the number in the tab strip (v0.4). They sit in a file of
 * their own so that `copy.ts` stays below its size; `COPY.compare` is this object. A sentence that holds a number or a name is a
 * function. A state is a word here, never a colour alone: Fixed is a plain word and does not say whether the run is better.
 */
import type { PreviousNone, SizeSaid, SizesChanged } from './extras';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The most sizes of one list of the screen size note: a report is input, and may hold any number of widths. */
const SIZES_SAID_MAX = 8;

const sizeSaid = ({ width, name }: SizeSaid): string => (name === null ? `${width} px` : `${name} (${width} px)`);

function sizesListed(sizes: readonly SizeSaid[]): string {
  const shown = sizes.slice(0, SIZES_SAID_MAX).map(sizeSaid).join(', ');
  return sizes.length > SIZES_SAID_MAX ? `${shown} and ${sizes.length - SIZES_SAID_MAX} more` : shown;
}

const heightsSaid = (resized: SizesChanged['resized']): string =>
  resized.slice(0, SIZES_SAID_MAX).map((r) => `${sizeSaid(r)} was ${r.then} high in the earlier run and is ${r.now} high now`).join('; ');

/** The `viewports` note with the sizes in words (D411): new and gone sizes, then the heights that changed at a width both runs used. */
function sizesNote({ added, removed, resized }: SizesChanged): string {
  const other = added.length === 0 && removed.length === 0 ? [] : [
    'The two runs used different screen sizes.',
    added.length === 0 ? '' : `New in this run: ${sizesListed(added)}.`,
    removed.length === 0 ? '' : `Not used in this run: ${sizesListed(removed)}.`,
    'Only a problem at a size that both used can be called fixed.',
  ];
  const heights = resized.length === 0 ? '' : `${heightsSaid(resized)}, so a problem there can come or go with no change to the app.`;
  return [...other, heights].filter((part) => part !== '').join(' ');
}

type NoteSentence = 'base-url' | 'command' | 'incomplete' | 'auth' | 'http-access' | 'dev-server' | 'viewports' | 'no-record';

export const COMPARE_COPY = {
  /** The number in the tab strip, short so that all eight tabs fit at 1280 px: what it counts is new findings, against the run the picker shows. */
  tabCount: (n: number) => `${n} new`,
  /** The same count in full, for a screen reader (the name of the tab after its label). */
  tabName: (n: number) => plural(n, 'new finding'),
  hint: 'Findings that are new, fixed or still there since an earlier run, and pages that got slower or faster. A finding here is counted once, on however many routes it is; one problem of the header can hold several.',
  /** The command that compares any two runs; the page names it where it explains why a comparison is missing and under the picker. */
  command: 'smokejumper compare',
  /** The command that names the other run: `--with` takes any run of the runs folder. */
  commandOther: 'smokejumper compare --with <run>',
  otherRun: 'To compare with any other run, use',
  repeatRun: 'To repeat this comparison, use',
  commandWith: (run: string, other: string) => `smokejumper compare ${run} --with ${other}`,
  oneSample: 'One comparison is one sample: a problem or a page can come and go from run to run, so check the history before you act on one change.',
  aiNotCompared: 'AI review results, judgments and anomalies are not compared.',
  none: {
    absent: 'This page was drawn without a comparison, so it shows no earlier run.',
    'no-earlier-run': 'No earlier run of this group or address was found.',
    'outside-runs-dir': 'This run is not in a runs folder, so its earlier runs cannot be found.',
    unreadable: 'The earlier run could not be read.',
    'no-pages': 'No page of this run was measured, so a comparison would only count the pages of the earlier run as missing.',
  } satisfies Record<'absent' | PreviousNone, string>,
  pickLabel: 'Compare with',
  option: (when: string, verdict: string, ref: string) => `${when} · ${verdict} · ${ref}`,
  verdict: { PASS: 'Passed', FAIL: 'Failed', INCOMPLETE: 'Incomplete' },
  runTitle: (ref: string) => `Compared with ${ref}`,
  meta: { made: 'Made', result: 'Result', command: 'Command', address: 'Address', commit: 'Commit', picked: 'Picked' },
  how: {
    group: 'the earlier run of this group',
    'command-and-base-url': 'the earlier run of the same command and address',
    chosen: 'chosen with smokejumper compare',
  },
  commitOn: (short: string, branch: string | undefined) => (branch === undefined ? short : `${short} on ${branch}`),
  /**
   * Each note says what it means for the reader, before the result. `then` and `now` are the two values that differ. A change of tool
   * version has no note: it is said once, in the heading of the lists (`lists.headingTool`), which is where the reader acts on it.
   */
  note: {
    'base-url': (then: string, now: string) =>
      `The two runs scanned different addresses (then ${then}, now ${now}). A page that exists on one site only counts as new or as fixed.`,
    command: (then: string, now: string) =>
      `The two runs were made by different commands (then ${then}, now ${now}). A command that visits fewer pages leaves the rest not checked, and not fixed.`,
    incomplete: 'At least one of the two runs did not finish. A problem it never reached is not called fixed.',
    auth: 'The two runs had a different sign-in. A signed-in run sees pages that a signed-out run does not.',
    'http-access': 'The two runs had a different HTTP access (headers or credentials). A page that one of them could not reach is not compared.',
    'dev-server': 'One of the runs was made against a dev server, which switches some rules off. Those rules are not compared.',
    viewports: 'The two runs used different screen sizes. Only a problem at a size that both used can be called fixed.',
    'no-record':
      'One of the runs was made before 0.4 and does not record which checks ran, so this comparison is weaker: a problem that is gone may be one that was not looked for.',
  } satisfies { [K in NoteSentence]: string | ((then: string, now: string) => string) },
  /** The screen size note when the sizes of both runs are known, and the two parts of it the terminal writes in its own way. */
  sizes: { note: sizesNote, list: sizesListed, heights: heightsSaid },
  /** One sentence with the result; Fixed is a count here, never a verdict on the run. */
  result: (c: { fresh: number; gating: number; fixed: number; slower: number; faster: number }) => {
    const parts: string[] = [];
    if (c.fresh > 0) parts.push(plural(c.fresh, 'new finding'));
    if (c.gating > 0) parts.push(`${plural(c.gating, 'finding')} that now ${c.gating === 1 ? 'fails' : 'fail'} the run`);
    if (c.fixed > 0) parts.push(`${plural(c.fixed, 'finding')} fixed`);
    if (c.slower > 0) parts.push(`${plural(c.slower, 'page')} slower`);
    if (c.faster > 0) parts.push(`${plural(c.faster, 'page')} faster`);
    return parts.length === 0 ? 'Nothing is new, fixed, slower or faster since then.' : `Since then: ${parts.join(', ')}.`;
  },
  /** Follows the result sentence, so that "nothing is new or fixed" never stands alone when a failing problem went another way (D423). */
  notFixed: (n: number) => `${plural(n, 'finding')} that failed the earlier run ${n === 1 ? 'does' : 'do'} not fail this one, and ${n === 1 ? 'is' : 'are'} not fixed.`,
  lists: {
    heading: 'What changed',
    headingTool: (then: string, now: string) => `The tool changed between these runs (then ${then}, now ${now}): a change in how problems are matched can show as fixed and new at once`,
    gating: (n: number) => `Fail the run now, and did not then (${n})`,
    fresh: (n: number) => `New findings (${n})`,
    fixed: (n: number) => `Fixed findings (${n})`,
    slower: (n: number) => `Pages that got slower (${n})`,
    faster: (n: number) => `Pages that got faster (${n})`,
    /** The one sentence that closes the lists: what was looked for and is empty (an empty list has no heading of its own). */
    nothingElse: (empty: readonly ('gating' | 'fresh' | 'fixed' | 'slower' | 'faster')[]): string => {
      const parts: string[] = [];
      if (empty.includes('gating')) parts.push('no finding that fails the run only now');
      if (empty.includes('fresh')) parts.push('no new finding');
      if (empty.includes('fixed')) parts.push('no finding fixed');
      const slower = empty.includes('slower');
      const faster = empty.includes('faster');
      if (slower && faster) parts.push('no page slower or faster');
      else if (slower) parts.push('no page slower');
      else if (faster) parts.push('no page faster');
      return `Nothing else: ${parts.join(', ')}.`;
    },
    more: (n: number) => `and ${n} more, not listed`,
  },
  /** The word in front of a row: a state is a word as well as a mark. */
  state: { gating: 'Fails now', fresh: 'New', fixed: 'Fixed' },
  moreRoutes: (n: number) => `and ${plural(n, 'more route')}`,
  page: {
    lcp: (now: string, was: string) => `LCP ${now}, was ${was}`,
    transfer: (now: string, was: string) => `transfer ${now}, was ${was}`,
    notMeasured: 'not measured',
    transferNotCompared: 'Transfer was not compared: it needs the request logs of both runs.',
  },
  counts: {
    heading: 'Counts',
    still: { term: 'Still there', means: 'in both runs' },
    nowIgnored: { term: 'Ignored now', means: 'in both runs, and ignored on purpose in this one' },
    unseen: { term: 'Not seen before', means: 'in this run only, and the earlier run did not look for them' },
    notCompared: { term: 'Not compared', means: 'a list was cut in one of the runs, or a limit that can hide them differs, so they cannot be told apart' },
  },
  notChecked: {
    heading: 'Not checked in this run',
    none: 'This run looked at everything that the earlier run did.',
    pages: (n: number) => `${plural(n, 'page')} of the earlier run ${n === 1 ? 'was' : 'were'} not in this run`,
    widths: (n: number) => `${plural(n, 'screen size')} of the earlier run ${n === 1 ? 'was' : 'were'} not used on some pages`,
    checks: (n: number) => `${plural(n, 'check')} of the earlier run did not run`,
    flows: (n: number) => `${plural(n, 'user journey', 'user journeys')} of the earlier run did not run as far`,
    rules: (n: number) => `${plural(n, 'rule')} that ${n === 1 ? 'was' : 'were'} on in the earlier run ${n === 1 ? 'is' : 'are'} off in this run`,
    cut: (n: number) => `A list was cut by its own limit in one of the runs on ${plural(n, 'route')}, so a problem there can be missing`,
    problems: (n: number) =>
      `${plural(n, 'finding')} of the earlier run cannot be called fixed, because this run did not look for ${n === 1 ? 'it' : 'them'}`,
  },
  config: {
    heading: 'Settings that differ',
    none: 'No setting of the config differs.',
    unknown: 'One of the runs did not record its config, so its settings cannot be compared.',
    then: 'then',
    now: 'now',
    more: (n: number) => `and ${n} more settings, not listed`,
  },
  /** What was checked less or judged more softly (D419). The changes themselves are said by `coverage-words`. */
  coverage: {
    heading: 'What changed in what was checked',
    see: 'See what changed in what was checked',
    seeShort: 'See what changed',
    softened: (n: number) => `Findings that no longer fail the run (${n})`,
    ignoredNow: (n: number) => `Ignored now (${n})`,
    specs: (n: number) => `Specs that differ (${n})`,
    notStored: 'The text of this spec is too long for a report to hold, so its lines do not show.',
    unheld: 'The two reports do not hold what changed in this spec.',
    moreChanges: (n: number) => `and ${plural(n, 'more change')}, not listed`,
    moreLines: (n: number) => `and ${plural(n, 'more line')}, not listed`,
    moreSpecs: (n: number) => `and ${plural(n, 'more spec')}, not listed`,
    andMore: (n: number) => `and ${n} more`,
  },
  history: {
    title: 'Earlier runs',
    hint: 'This run and the runs before it, newest first. Must fix and Should fix count problems, as the header does: a problem on many routes is one. A blank is a run that has no value, never a zero.',
    cols: { run: 'Run', verdict: 'Result', must: 'Must fix', should: 'Should fix', lcp: 'Median LCP', checked: 'Checked' },
    notRecorded: 'not recorded',
    caption: (n: number) => `${plural(n, 'run')}, newest first`,
    thisRun: 'This run',
    notMeasured: 'not measured',
    cut: (max: number) => `Older runs are not listed: the history holds at most ${plural(max, 'run')}.`,
    figureNone: 'No run has a median LCP, so there is no line.',
    figure: (n: number, low: string, high: string) => `Median LCP of ${plural(n, 'run')}, oldest at the left. Lowest ${low}, highest ${high}.`,
    figureText: (values: readonly string[]) => `Median LCP, oldest run first: ${values.join(', ')}.`,
    figureThis: 'this run',
  },
  /** The charts of the Compare tab (D415). A direction is a word; each chart has its sentence for a reader who cannot see it. */
  charts: {
    thisRun: 'this run',
    unfinished: 'did not finish',
    problems: 'Problems in each run',
    problemsHint: 'Oldest at the left. The same numbers are in the table below.',
    problemsAxis: 'Problems',
    median: 'Median load time (LCP) in each run',
    medianHint: 'Oldest at the left, in seconds. A gap is a run that has no value.',
    medianAxis: 'Median load time (seconds)',
    time: 'Load time (LCP), before and now',
    timeAxis: 'Load time (seconds)',
    size: 'Transferred size, before and now',
    sizeAxis: 'Transferred (MB)',
    pairsHint: 'The pages that changed most, at most 10. An outlined bar is before, a filled bar is now.',
    before: 'Before',
    now: 'Now',
    change: { slower: 'slower', faster: 'faster', larger: 'larger', smaller: 'smaller' },
    by: (change: string, amount: string) => `${change} by ${amount}`,
    none: 'No page got clearly slower, faster, larger or smaller, so there is no chart of before and now.',
    noneTime: 'No page changed its load time enough to show, so there is no chart of load time.',
    noneSize: 'No page changed its transferred size enough to show, so there is no chart of size.',
    sizeCut: 'The lists of pages are cut, biggest change of load time first, so a page with a large change of size can be missing here.',
    page: 'One page over the runs',
    pageHint: 'Oldest at the left. The dashed line is the median of the earlier runs. A gap is a run that has no value.',
    pageLabel: 'Page and measure',
    metric: { lcp: 'load time', cls: 'layout shift', inp: 'response to input', transfer: 'transferred size' },
    axis: { lcp: 'Load time (seconds)', cls: 'Layout shift (score)', inp: 'Response to input (milliseconds)', transfer: 'Transferred (MB)' },
    medianOf: (value: string) => `Median of earlier runs: ${value}`,
    numbers: 'The numbers as a table',
    colRun: 'Run',
    /** The text of a chart for a reader who cannot see it. */
    problemsText: (runs: number, must: number, should: number, unfinished: number) =>
      `Bar chart of problems in ${plural(runs, 'run')}. This run has ${must} Must fix and ${should} Should fix.${unfinished > 0 ? ` ${plural(unfinished, 'run')} did not finish.` : ''}`,
    medianText: (values: readonly string[]) => `Line chart of the median load time, oldest run first: ${values.join(', ')}.`,
    pairsText: (title: string, rows: readonly string[]) => `${title}: ${rows.join('; ')}.`,
    pairText: (name: string, before: string, now: string, change: string) => `${name} ${before} before, ${now} now, ${change}`,
    pageText: (name: string, metric: string, values: readonly string[], median: string) =>
      `Line chart of the ${metric} of ${name}, oldest run first: ${values.join(', ')}. The median of the earlier runs is ${median}.`,
  },
  /** The Performance tab: pages out of line with their own history. */
  trends: {
    title: 'Pages against their own history',
    hint: 'Each page is compared with the median of its earlier runs. A page needs 3 earlier runs to be listed. Out of line first.',
    none: 'No page has 3 earlier runs to compare with yet.',
    more: (n: number) => `and ${n} more, not listed`,
    metric: { lcp: 'LCP', cls: 'CLS', inp: 'INP', transfer: 'Transfer' },
    state: { slower: 'Slower', faster: 'Faster', steady: 'In line' },
    sentence: (metric: string, now: string, median: string, state: 'slower' | 'faster' | 'steady') =>
      `${metric} is ${now} in this run. The median of the earlier runs is ${median}, so this page is ${
        state === 'steady' ? 'in line with its own history' : `${state} than its own history`
      }.`,
    line: (values: readonly string[]) => `The last values, oldest first: ${values.join(', ')}.`,
    faster: (n: number) => `Pages that got faster (${n})`,
    fasterNone: 'No page got faster.',
  },
} as const;
