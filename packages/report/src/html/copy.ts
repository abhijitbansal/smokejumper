import { appSourceLabel, LOST_SIGN_IN, REFUSED, UNREAD_LINKS, type AppVersionSource, type Finding, type GitReason } from '@smokejumper/core';
import { REVIEWED_STALE_DAYS, type Category, type Level } from '../classify';
import { cutText } from '../escape';
import { A11Y_RULES, a11yTodo } from './copy-a11y';
import { COMPARE_COPY } from './copy-compare';
import { PREVIOUS_SCAN_FOLDERS } from './extras';

/**
 * Every sentence the page says, in one place, from `.scratch/mocks/copy.md` (Task 5): one group per tab, then the groups the
 * tabs share. A sentence that holds a number is a function, so the one rule for "1 route" and "2 routes" is written once.
 * One name per thing: route (a pattern such as /products/[id]), URL (one real address), screen size, check, user journey,
 * Must fix, fails the run, suggestion, limit, could not be checked.
 */
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const listOf = (n: number, one: string, items: readonly string[]): string => `${plural(n, one)} (${items.join(', ')})`;

/** A crawl keeps at most this many URLs of a grouped finding (`Finding.urls`). */
const KEPT_URLS = 20;

const widthsAll = 'at every screen size';
const widthsNamed = (names: readonly string[]): string => `on ${names.join(', ')}`;
const widthsPx = (width: number): string => `at ${width} px`;
/** `375`, `375 and 768`, `375, 768 and 1440`. */
const listed = (list: readonly number[]): string => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/** The names of the three screen sizes a run had by default before 0.4.0, for a report that names no screen. */
const WIDTH_NAMES: Readonly<Record<number, string>> = { 375: 'phone', 768: 'tablet', 1440: 'desktop' };
const DEFAULT_WIDTHS = [375, 768, 1440];

/** A screen as `run.screens` records it. */
type NamedScreen = Readonly<{ name: string; width: number; height: number }>;

/** What people call the built-in screens whose name is not a word of its own; any other name is shown as it was typed (D411). */
const SCREEN_WORDS: Readonly<Record<string, string>> = { 'windows-16': '16-inch Windows laptop', 'macbook-16': '16-inch MacBook Pro' };
/** The most characters of a screen's name the page shows: a report is input, and a config takes no longer one. */
const SCREEN_NAME_MAX = 32;

/** A screen's name in words, or null for one that is only named after its width (`1440px`). */
function screenName({ name, width }: NamedScreen): string | null {
  if (name === '' || name === `${width}px`) return null;
  if (Object.hasOwn(SCREEN_WORDS, name)) return SCREEN_WORDS[name] as string;
  return name.length > SCREEN_NAME_MAX ? `${name.slice(0, SCREEN_NAME_MAX)}…` : name;
}

/** The name of the screen of a width among the run's, or null when it has none. */
function nameOfWidth(width: number, screens: readonly NamedScreen[]): string | null {
  const screen = screens.find((s) => s.width === width);
  return screen === undefined ? null : screenName(screen);
}

/** A screen with its size, where a size is first said: `16-inch MacBook Pro (1728 x 1117)`; one with no name is its size. */
function screenWithSize(screen: NamedScreen): string {
  const name = screenName(screen);
  const size = `${screen.width} x ${screen.height}`;
  return name === null ? size : `${name} (${size})`;
}

/** The sizes of a finding, ascending: by name where the run's screens have one, else in pixels; null when none has a name. */
function namedSizes(at: readonly number[], screens: readonly NamedScreen[]): string[] | null {
  const names = at.map((w) => nameOfWidth(w, screens));
  return names.every((name) => name === null) ? null : at.map((w, i) => names[i] ?? `${w} px`);
}

/** The sizes of a report that names no screen: the names of 0.3 for its three default sizes, and only for those. */
function namesOfOldRun(at: readonly number[], runWidths: readonly number[]): string[] | null {
  const run = [...new Set(runWidths)].sort((a, b) => a - b);
  const isDefaultRun = run.length === DEFAULT_WIDTHS.length && run.every((w, i) => w === DEFAULT_WIDTHS[i]);
  return isDefaultRun && at.every((w) => WIDTH_NAMES[w] !== undefined) ? at.map((w) => WIDTH_NAMES[w] as string) : null;
}

const isEverySize = (at: readonly number[], runWidths: readonly number[]): boolean => runWidths.length > 1 && runWidths.every((w) => at.includes(w));

/**
 * Where a finding was seen, in words. `runWidths` are the screen sizes of the run and `screens` its `run.screens`, absent in a
 * report written before 0.4.0. A finding at every size of a run that has two or more says "at every screen size"; else the sizes
 * are named where they have a name, and said in pixels where they have none.
 */
function widthsSentence(viewports: readonly number[], runWidths: readonly number[], screens?: readonly NamedScreen[]): string {
  const at = [...new Set(viewports)].sort((a, b) => a - b);
  if (at.length === 0) return '';
  if (isEverySize(at, runWidths)) return widthsAll;
  const names = screens === undefined ? namesOfOldRun(at, runWidths) : namedSizes(at, screens);
  if (names !== null) return widthsNamed(names);
  return at.length === 1 ? widthsPx(at[0] as number) : `at ${at.join(', ')} px`;
}

/** The `Screen sizes` cell of a table: the names of the sizes, "every size" for all of them; widths for a report that names none. */
function sizesCell(viewports: readonly number[], runWidths: readonly number[], screens?: readonly NamedScreen[]): string {
  if (screens === undefined) return viewports.join(', ');
  if (isEverySize(viewports, runWidths)) return 'every size';
  return (namedSizes(viewports, screens) ?? viewports.map(String)).join(', ');
}

const checkedAll = (n: number, unit: 'route' | 'URL' = 'route'): string => `${plural(n, unit)} checked`;
const checkedNot = (checked: number, total: number, unit: 'route' | 'URL' = 'route'): string =>
  `${checked} of ${plural(total, unit)} checked; ${total - checked} could not be`;
/** The routes that their specs expect to redirect (D571): they are in no count of checked routes. */
const redirectCount = (n: number): string => `${plural(n, 'route')} ${n === 1 ? 'redirects' : 'redirect'} as expected`;

/** The state of a route at one screen size, in words (the mark before it has a shape for each). */
const MARK_WORDS = { ok: 'no problem', problem: 'a problem to fix', unchecked: 'could not be checked', skipped: 'skipped, the time ran out', redirected: 'redirects as expected' } as const;

export const COPY = {
  widths: widthsSentence,
  /** The names of the screen sizes (D411). */
  sizes: { cell: sizesCell, name: nameOfWidth, withSize: screenWithSize },
  level: { must: 'Must fix', should: 'Should fix', look: 'Worth a look', ignored: 'Ignored' } satisfies Record<Level, string>,
  category: {
    a11y: 'Accessibility', layout: 'Layout', content: 'Content', errors: 'Errors', network: 'Network', links: 'Links',
    performance: 'Performance', security: 'Security', unchecked: 'Could not be checked',
  } satisfies Record<Category, string>,

  /** The header, the legend and the counts on the tab labels. Each count says what it counts. */
  shell: {
    legendTitle: 'What the marks mean',
    legendLong: {
      must: 'Fails the run. Fix these first.',
      should: 'Does not fail the run. Fix these soon.',
      look: 'Low importance. Look when you have time.',
      ignored: 'Hidden on purpose: a spec, the config or ignore.json says so.',
    } satisfies Record<Level, string>,
    legendShort: { must: 'Fails the run', should: 'Fix soon', look: 'Low importance', ignored: 'Hidden on purpose' } satisfies Record<Level, string>,
    legendAi: 'AI: written by a model, advisory, never fails the run.',
    /** The masthead: the address that was scanned, the run facts that stay under it, and the switch between Day and Night. */
    scanned: 'Scanned',
    scannedNone: 'not recorded',
    runReference: 'Run reference',
    command: 'Command',
    modeToggle: 'Night mode',
    /** The name of the arrow at the right edge of the tab strip, shown while tabs lie beyond it. */
    tabsNext: 'Show more tabs',
    /** The stats line under the address: the run's own numbers, each with its unit, in the names of the rest of the page. */
    stat: {
      urls: (n: number) => `${plural(n, 'URL')} visited`,
      routes: (n: number) => plural(n, 'route'),
      widths: (n: number) => plural(n, 'screen size'),
      checks: (n: number) => plural(n, 'check'),
      must: (n: number) => `${n} Must fix`,
      should: (n: number) => `${n} Should fix`,
      took: (duration: string) => `took ${duration}`,
    },
    tab: {
      findings: (mustFix: number) => `${mustFix} must fix`,
      routes: (n: number) => plural(n, 'route'),
      /** What the verdict of the tab sums: the limits exceeded and the tips, so the word is not "tip". */
      performance: (n: number) => plural(n, 'finding'),
      network: (n: number) => plural(n, 'problem'),
      reviewNotRun: 'not run',
      reviewItems: (n: number) => plural(n, 'suggestion'),
      reviewJudged: (n: number) => `${n} judged`,
    },
  },

  /** The one sentence of the verdict. `unit` is `URL` for a crawl of one pattern route. */
  verdict: {
    word: { fail: 'Failed', pass: 'Passed', incomplete: 'Incomplete' },
    /** In place of "Passed" where a journey of a draft spec failed. */
    wordDrafts: 'A draft failed',
    passClean: (routes: number) => `Nothing to fix: every check passed on all ${plural(routes, 'route')}.`,
    passRedirected: (routes: number) => `Nothing to fix: ${redirectCount(routes)}, and no page was checked.`,
    /** An incomplete run that ran out of budget: how much was checked. The causes follow in `incompleteBecause`; a crash has `crashed`. */
    incomplete: (checked: number, total: number) => `The run stopped early: ${checked} of ${plural(total, 'route')} checked. Fix the cause and run again.`,
    /** An incomplete run that did not stop early: routes the run could not check, a check that threw, a flow that needs a model. */
    incompleteUnchecked: (checked: number, total: number) => `${checkedNot(checked, total)}. Fix the cause and run again.`,
    incompleteThrew: (passes: number) => `A check did not complete on ${plural(passes, 'page pass', 'page passes')}. Fix the cause and run again.`,
    incompleteLinks: 'The links of the start page could not be read, so no other page was looked for. Fix the cause and run again.',
    incompleteSignIn: 'Every link was sent to another site, so no linked page was checked. The sign-in may be lost: sign in again and run again.',
    incompleteNeedModel: (flows: number) =>`${plural(flows, 'flow')} ${flows === 1 ? 'needs' : 'need'} a model or a cached action, so the run is incomplete.`,
    incompleteAmbiguous: (flows: number) => `${plural(flows, 'flow')} ${flows === 1 ? 'is' : 'are'} stopped by a name that several elements have, so the run is incomplete.`,
    // no "run again": a refusal is not worked around
    incompleteRefused: (checks: number) => `The site refused ${plural(checks, 'page check')}, which looks like protection against automated visits. What it refused was not checked.`,
    crashed: (message: string) => `The run stopped early after an error: ${message}.`,
    incompleteBecause: (causes: string) => `The run is incomplete because ${causes}.`,
    /** `behind` stands after the problems, as the findings behind them do in `summary.md` */
    failAndUnchecked: (problems: number, unchecked: number, unit: 'route' | 'URL' = 'route', behind = '') =>
      `${plural(problems, 'problem')} must be fixed${behind}; ${plural(unchecked, unit)} could not be checked`,
    mustFixOnly: (problems: number) => `${plural(problems, 'problem')} must be fixed`,
    uncheckedOnly: (unchecked: number, unit: 'route' | 'URL' = 'route') => `${plural(unchecked, unit)} could not be checked`,
    passWithSuggestions: (suggestions: number, routes: number) =>
      `Nothing must be fixed. ${plural(suggestions, 'smaller problem')} on ${plural(routes, 'route')}.`,
    /** The first sentence of a run that passed though journeys of its draft specs failed. */
    draftJourneys: (journeys: number) =>
      journeys === 1
        ? '1 journey failed; it is a draft, so it does not count yet.'
        : `${journeys} journeys failed; they are drafts, so they do not count yet.`,
    /** Why a run of draft specs passes (D449). `all`: the specs counted are every spec that ran. */
    passForDrafts: (specs: number, all: boolean, findings: number) => {
      const who = specs === 1 ? `${all ? 'the' : '1'} spec is a draft` : `${all ? 'the ' : ''}${specs} specs are drafts`;
      return `PASS because ${who}: ${plural(findings, 'finding')} would fail an approved spec`;
    },
    /** follows the AI mark, on one line of a phone's first screen (D364) */
    ruleFails: (n: number) => `judged ${plural(n, 'spec rule')} as failed (advisory)`,
    /** follows the AI mark, before the names that a phone shows below the list of fixes (D473) */
    failedNamed: 'judged as failed',
    /** opens the statements past those named */
    moreRules: (n: number) => `and ${n} more`,
    /** where the summary counts failures that the report does not hold: all of them (null), or so many */
    rulesNotListed: (n: number | null) => `the report does not list ${n === null ? 'them' : `${n} of them`}`,
  },

  /** The problems of most pages and of the server (D560). */
  site: {
    title: 'Site-wide and platform',
    count: (problems: number) => plural(problems, 'problem'),
    reach: (problems: number, pages: number) => `${plural(problems, 'problem')} on ${plural(pages, 'page')}`,
    owner: (owner: string) => `Likely owner: ${owner}`,
    owners: {
      hosting: 'hosting or server settings',
      'shared-layout': 'a shared layout or component',
      'third-party': "another party's server",
      unknown: 'not shown by the findings',
    },
    /** Before the first pages in `summary.md`; on the page they are under the line of how far the row reaches. */
    pages: 'Pages',
    morePages: (n: number) => `and ${n} more`,
  },
  overview: {
    fixTitle: 'Fix these first',
    fixTitleSuggestions: 'Worth fixing first',
    fixRest: (n: number) => `Show ${n} more on Findings`,
    aiRest: (n: number) => `Show ${n} more from the AI review`,
    andMorePages: (n: number) => `and ${plural(n, 'more page')}`,
    polishTitle: 'Small polish',
    polishCount: (n: number) => `${plural(n, 'small thing')} the AI review saw; ${n === 1 ? 'it stops' : 'none stops'} ${n === 1 ? 'no visitor' : 'a visitor'}`,
    polishEverywhere: 'On several pages',
    polishLink: 'Read them in full on Review',
    detailsTitle: 'Run details',
    detailsHold: (warnings: number) => `how this run was set up, the counts by kind and by route${warnings === 0 ? '' : `, ${plural(warnings, 'warning')}`}`,
    moreAlikeWarnings: (n: number) => `and ${n} more like it`,
    /** Beside the heading of the fix list: how many problems (groups) its cards stand for, of how many there are (D447). */
    fixCount: (listed: number, all: number) => (listed === all ? String(all) : `${listed} of ${all}`),
    /** Under a card of several groups, and the link to each of them; its route follows the words. */
    standsFor: (n: number) => `stands for ${n} problems`,
    problemOn: (n: number) => `Problem ${n} on`,
    /** After the routes a merged card names. */
    andMore: (n: number) => `and ${n} more`,
    /** After the address of a card of failed requests of one host: how many other addresses it stands for. */
    moreFromHost: (n: number) => `and ${n} more from this host`,
    /** After the AI badge of a finding of the AI review in the list of fixes (D448). */
    aiSuggestMark: (severity: string, confidence: string) => `suggestion, ${severity} importance · ${confidence} confidence`,
    /** The "where" of a fix: the route, and how many URLs it stands for when that is more than one. */
    whereUrls: (route: string, urls: number) => (urls > 1 ? `${route} (${plural(urls, 'URL')})` : route),
    kindTitle: 'Problems by kind',
    routeTitle: 'Routes with the most problems',
    speedLabel: 'Speed',
    speedRequestOnly: (slowest: string) => `Page load: not measured. Slowest request: ${slowest}, nothing slow.`,
    speedOk: (slowest: string) => `Nothing is slow: the slowest page loaded in ${slowest}.`,
    /** `limit` is the limit the findings carry (the config sets it); with none stored the sentence names no limit. */
    speedWarn: (n: number, worst: string, limit: string | undefined) =>
      `Slow in places: ${plural(n, 'page or request', 'pages or requests')}${limit === undefined ? '' : ` over ${limit}`} (worst ${worst}). This does not fail the run.`,
    speedNone: 'Not measured: this run did not record a page load time.',
    allClear: 'Nothing to fix.',
    kindHead: 'Kind',
    secretTitleMany: (n: number) => `${n} secrets exposed`,
    secretLinkMany: (n: number) => `See all ${n} on Findings`,
    /** A check is a page pass; a journey pass is a user journey, as the run line says (F15). */
    limitTime: (checks: number, journeys: number) =>
      `${[checks > 0 ? plural(checks, 'check') : '', journeys > 0 ? plural(journeys, 'user journey') : ''].filter((part) => part !== '').join(' and ')} skipped because the time ran out.`,
    /** What kept a route from being checked, after a count: "2 needs a sign-in" reads "1 needs a sign-in, 1 did not load". */
    kindWord: {
      unreachable: 'did not load',
      'redirected-offsite': 'sent to another site',
      'redirected-to-login': 'needs a sign-in',
      'redirected-elsewhere': 'sent to another page',
      'wrong-redirect': 'did not redirect as expected',
    },
    kindWordUnknown: 'was not checked',
    kindWordRefused: 'refused by the site',
    refused: (checks: number) => `The site refused ${plural(checks, 'page check')}, which looks like protection against automated visits. No check ran on what it refused.`,
    /** `gates` is whether some finding over the fail limit fails the run: not on a dev server, not a baselined one, not on a draft spec. */
    speedFail: (n: number, worst: string, limit: string | undefined, gates: boolean) =>
      `Slow: ${plural(n, 'page or request', 'pages or requests')}${limit === undefined ? '' : ` over ${limit}`} (worst ${worst}). This ${gates ? 'fails' : 'does not fail'} the run.`,
    secretTitle: 'A secret is exposed',
    secretLead:
      'Anyone who opens these pages can copy a secret. The run does not fail, but treat the key as leaked: remove it and replace it.',
    secretLink: 'See where',
    secretWhat: { 'secret-in-page': 'a key in the page HTML', 'secret-in-url': 'a key in a web address' },
    limitsTitle: 'Not covered by this run',
    /** On a failing run, what was found and fails nothing, apart from the fixes. */
    advice: (should: number, look: number) =>
      `Advice, which fails nothing: ${[should > 0 ? `${should} should fix` : '', look > 0 ? `${look} worth a look` : ''].filter((part) => part !== '').join(', ')}.`,
    adviceLink: 'Read the advice',
    /** Before the words of `gatePhrase`. */
    gate: (words: string) => `Gate: ${words}.`,
    pageLimit: (checked: number, more: number, max: number) =>
      `Page limit reached: checked ${plural(checked, 'page')} and found at least ${more} more. Raise it with --max-pages <n> (up to ${max}).`,
    safety: (paths: readonly string[]) => `Not requested, because a signed-in run never touches destructive addresses: ${paths.join(', ')}.`,
    notChecked: (n: number, unit: 'route' | 'URL', why: string) => `${plural(n, unit)} could not be checked: ${why}.`,
    aiTitle: 'Did an AI look?',
    aiReview: 'Review of the pages',
    aiAnalysis: 'Anomalies in the numbers',
  },

  findings: {
    title: 'Findings',
    /** `fixes` is the number of cards: a defect found on 20 routes is 20 findings and one fix, which the header and the tab labels count (F7). */
    intro: (n: number, fixes: number) => `${plural(n, 'finding')}${fixes === n ? '' : `, ${plural(fixes, 'fix', 'fixes')}`}. Each says what it is, where, why it matters and what to do.`,
    where: 'Where',
    why: 'What was seen',
    request: 'Request',
    reason: 'Reason',
    noAddress: 'address not recorded',
    todo: 'What to do',
    copy: 'Copy',
    copied: 'Copied',
    more: 'More',
    check: 'Check',
    severity: 'Importance',
    target: 'Target',
    routes: 'Routes',
    id: 'Id',
    /** The reason a config rule gave for ignoring a finding. */
    suppressed: (reason: string, from?: 'spec' | 'file' | 'config') =>
      `suppressed: ${reason}${from ? ` (written in ${{ spec: 'a spec file', file: 'smokejumper/ignore.json', config: 'the config' }[from]})` : ''}`,
    ignoredToggle: (n: number) => `Show ${n} ignored`,
    /** The summary of the closed fold that holds the ignored cards. */
    // a spec file, the config or ignore.json can be what says so: the words name none of them
    ignoredFold: (n: number) => `${plural(n, 'finding')} ignored on purpose`,
    /** The label of the row that says whether a finding is new, in the baseline or ignored. */
    status: 'Status',
    widthsAll,
    widthsNamed,
    widthsPx,
    urls: (n: number) => plural(n, 'URL'),
    onUrls: (n: number) => `on ${plural(n, 'URL')}`,
    showUrls: (n: number) => `Show the ${plural(n, 'URL')}`,
    urlsMore: (total: number) => `Showing ${KEPT_URLS} of ${total} URLs (the report keeps ${KEPT_URLS}).`,
    headers: 'Headers the page sent',
    /** The disclosure of a card that stands for several pages (D414): `n` counts routes. */
    alsoOn: (n: number) => `Also on ${n} other ${n === 1 ? 'page' : 'pages'}`,
    /** The other elements of the page on screen; `named` is whether every finding of that page names an element. */
    moreHere: (n: number, named: boolean) => `and ${n} more${named ? ` ${n === 1 ? 'element' : 'elements'}` : ''} on this page`,
    /** A row that joins elements of one size over several pages (D457): `n` counts elements, beyond the one named. */
    moreAlike: (n: number) => `and ${n} more ${n === 1 ? 'element' : 'elements'} like it`,
    address: 'Address',
    /** Under a page past the ones a card renders; the finding's id follows it. */
    beyond: 'The pictures and files of this page are not on this report page. Look in report.json for the id',
  },

  /** The Ignore button of a card and the bar that builds the command (D413). The page only builds the command: it writes nothing. */
  ignore: {
    open: 'Ignore',
    page: 'On this page only',
    everywhere: 'Everywhere',
    everywhereOf: (entries: number) => `Everywhere (${entries} entries)`,
    remove: 'Remove from the list',
    listedPage: 'In the list: this page',
    listedEverywhere: 'In the list: everywhere',
    listedOther: 'In the list: another page',
    pageNote: 'This page did not load, so there is nothing to ignore. To leave it out of runs, add it to exclude in the config.',
    barTitle: 'Findings to ignore',
    countOne: 'finding chosen',
    countMany: 'findings chosen',
    reason: 'Why ignore them? (required)',
    needReason: 'Type a reason to see the command.',
    dropped: 'Some characters were left out, so the command is safe to paste.',
    explain: 'The page cannot change your project, so paste this in the project’s folder. The next run then lists them under Ignored.',
  },

  /**
   * `report --live` (D413): `hint` is in the Ignore bar of the page on disk, the rest is what the live page writes. It is apart from
   * `ignore`, whose whole text is part of the script of `report.html`.
   */
  live: {
    hint: 'Or open the report with smokejumper report --live to save from the page.',
    explain: 'Save writes the file smokejumper/ignore.json in your project. Nothing else changes.',
    save: 'Save',
    needReason: 'Type a reason, then save.',
    undo: 'Undo',
    ignored: 'Ignored from the next run',
    everywhere: 'on every page',
    reason: 'Reason',
    savedOne: 'finding saved to',
    savedMany: 'findings saved to',
    removedOne: 'entry removed from',
    removedMany: 'entries removed from',
    effect: 'This takes effect with the next run. Commit the file.',
    gone: 'The server did not answer. Check that smokejumper report --live is still running, then try again.',
    trace: 'trace (open it from the run folder)',
  },

  /** The picture of a finding and what its caption says is on it (D410). */
  picture: {
    show: 'Show the picture',
    showAt: (width: number) => `Show the picture at ${width} px`,
    box: 'The box marks the element.',
    edge: (width: number) => `The dashed line is the right edge of the ${width} px screen.`,
    screen: (width: number) => `Screen width: ${width} px.`,
    plain: (width: number | undefined) => `${width === undefined ? 'Nothing' : `Taken at ${width} px. Nothing`} is marked on this picture.`,
    altBox: 'a box round the element',
    altEdge: 'a dashed line at the right edge of the screen',
  },

  /** The pictures of a finding of the AI review: which part of the page each shows, and that the review names no place on it. */
  reviewPicture: {
    screen: 'the first screen',
    whole: 'the whole page',
    part: (n: number) => `part ${n} of the page`,
    notMarked: 'The review names the picture, not the exact place, so nothing is marked on it.',
    marked: (at: string) => `The place is “${at}”, the text the review names.`,
    alsoNamed: 'The review names this picture too.',
    showFirst: 'Show the first screen of the page',
    notNamed: 'The review names no picture, so the fault may be further down.',
  },

  a11y: {
    title: 'Accessibility',
    impact: {
      critical: 'Critical: blocks some people completely',
      serious: 'Serious: a major barrier',
      moderate: 'Moderate: causes friction',
      minor: 'Minor: a small annoyance',
    },
    element: 'Element',
    html: 'HTML',
    help: 'How to fix',
    helpLink: (rule: string) => `Read the axe guide for ${rule}`,
  },

  routes: {
    title: 'Routes',
    howTo:
      'Each row is a route: an address pattern such as /products/[id]. Over each picture stand its screen width and whether something is to be fixed there. Open a row for the load times. Routes with a problem come first; the rest are folded.',
    checkedAll,
    checkedNot,
    clean: (n: number) => `${plural(n, 'route')} with no Must fix or Should fix items`,
    /** The findings cell of a route row: only the levels that are not zero, or `none`. */
    items: (must: number, should: number, look: number) =>
      [must > 0 ? `${must} must fix` : '', should > 0 ? `${should} should fix` : '', look > 0 ? `${look} worth a look` : '']
        .filter((part) => part !== '')
        .join(', ') || 'none',
    loadAt: 'Page load at each size',
    lcpAt: 'Main content shown (LCP) at each size',
    journeys: 'User journeys',
    /** The strip above the rows: every route, or how many could not be checked (`notChecked` is the number `countRun` gives). */
    checked: ({ routes, notChecked, redirected = 0 }: { routes: number; notChecked: number; redirected?: number }) =>
      (notChecked <= 0 ? checkedAll(routes - redirected) : checkedNot(Math.max(0, routes - redirected - notChecked), routes - redirected))
      + (redirected > 0 ? `; ${redirectCount(redirected)}` : ''),
    more: 'Details',
    /** The checks of a route that did not complete (D140), by id; `links` is no check, so it is said in words. */
    incomplete: (ids: readonly string[]) =>
      `incomplete: ${ids.map((id) => (id === UNREAD_LINKS ? 'start page links not read' : id === LOST_SIGN_IN ? 'links led to another site, sign-in may be lost' : id === REFUSED ? 'the site refused the page' : id)).join(', ')}`,
    tags: 'Tags',
    tagFilter: 'Show only routes with a tag',
    /** The number after a tag in the filter: the routes of the run that hold it. */
    tagCount: (n: number) => plural(n, 'route'),
    /** The page lists the first URLs of a route with many, as text. */
    urlsShown: (shown: number, total: number) => `Showing the first ${shown} of ${plural(total, 'URL')}.`,
    /** What a mark of a screen size says, in words, over the picture of that size. */
    mark: MARK_WORDS,
    widthMark: (width: number, mark: keyof typeof MARK_WORDS) => `${width} px: ${MARK_WORDS[mark]}`,
  },

  performance: {
    notMeasured: 'not measured',
    /** `exceeded` and `tips` count the findings of the speed checks that are not ignored (a slow warning is a tip), so the three numbers can be checked against Findings (Fable F28). */
    verdict: ({ exceeded, tips, routes }: { exceeded: number; tips: number; routes: number }) =>
      `${plural(exceeded, 'limit')} exceeded, ${plural(tips, 'tip')}, on ${plural(routes, 'route')}`,
    /** `fail` is the fail limit the run was judged by (`10 s`); with none stored the sentence names no number. */
    verdictOk: (fail: string | undefined) => `No page or request went over the fail limit${fail === undefined ? '' : ` of ${fail}`}. Tips never fail the run.`,
    verdictBad: 'A page or request went over the fail limit, so the run fails.',
    /** In place of `verdictOk` when a page was over the fail limit on its first load and not on its second. */
    verdictOnce: 'No page was over the fail limit twice. Tips never fail the run.',
    vitalsTitle: 'How fast pages feel',
    vitalsIntro: 'Each value is the worst over all screen sizes. Open the route on Routes to see every size.',
    limitLine: (good: string, poor: string) => `Good: ${good} or less. Poor: over ${poor}.`,
    inpNote:
      'INP was not measured. It needs a click or a key press on the page, and a plain page load has none. A user journey that clicks gives a value.',
    cleanFold: (n: number, unit: 'route' | 'URL' = 'route') => `${plural(n, unit)} with every measure good`,
    measuresCaption: "The worst value of each measure over all pages and screen sizes, against Google's limits",
    problemCaption: (n: number, unit: 'route' | 'URL' = 'route') => `${plural(n, unit)} with a measure that is not good`,
    /** The band of a value against Google's limits, in a word (the colour is never the only sign). */
    word: { good: 'Good', 'needs-work': 'Needs work', poor: 'Poor' },
    cols: { measure: 'Measure', meaning: 'What it means', limits: "Google's limits", worst: 'Worst value', verdict: 'Verdict', route: 'Route', url: 'URL' },
    /** The plain name of each vital, what it means and Google's limits (TBT: Lighthouse's own pair); `limitLine` joins `good` and `poor`. */
    vital: {
      lcp: { name: 'LCP: main content shown', plain: 'How long until the biggest thing on the page (a headline or a picture) is on screen.', good: '2.5 s', poor: '4 s' },
      cls: {
        name: 'CLS: layout jumping',
        plain: 'How much the page moves around while it loads, like a button that slides away as you tap it. No unit.',
        good: '0.1',
        poor: '0.25',
      },
      inp: { name: 'INP: reaction to a click', plain: 'How long the page takes to respond after a tap or key press.', good: '200 ms', poor: '500 ms' },
      ttfb: { name: 'TTFB: server reply', plain: 'How long until the server sends the first byte of the page.', good: '0.8 s', poor: '1.8 s' },
      tbt: {
        name: 'TBT: page too busy to react',
        plain: 'How long the page was too busy to react to a tap or key press while it loaded.',
        good: '200 ms',
        poor: '600 ms',
      },
    },
    slowTitle: 'Slow pages and requests',
    /** `warn` and `fail` are the limits of the run (`perf.slowWarnMs`, `perf.slowFailMs`); a limit that is not stored is named in words. */
    slowIntro: (warn: string | undefined, fail: string | undefined) =>
      `Over ${warn ?? 'the warn limit'} warns. Over ${fail ?? 'the fail limit'} on your own site fails the run. Another company's server only warns, and a request that never finished only warns. A page over the fail limit is loaded a second time, and fails only when both loads are over it.`,
    /** The same fact as the Overview's speed line: a run with no page load time says "not measured", never "nothing slow". */
    slowNotMeasured: 'Not measured: this run did not record a page load time, so nothing can be said about slow pages.',
    slowNone: (warn: string | undefined) => (warn === undefined ? 'No page or request went over the warn limit.' : `No page or request took over ${warn}.`),
    slowLoad: (took: string, limit: string) => `Page took ${took} to load (over ${limit})`,
    /** `times` is `10.7 s, then 2.0 s`; `limit` is said when both loads were over it. */
    slowTwice: (times: string, limit: string | undefined) =>
      `Page took ${times}${times.endsWith('load') ? '' : ' on a second load'}${limit === undefined ? '' : ` (over ${limit})`}`,
    /** `where` is what the request asked for, such as `GET /api/feed`. */
    slowRequest: (where: string, took: string, limit: string) => `${where} took ${took} (over ${limit})`,
    /** `limit` is the fail limit the check wrote on the finding (`details.threshold`). */
    slowPending: (request: string, limit: string) => `${request} did not finish within ${limit}`,
    slowFails: 'fails the run',
    slowWarning: 'warning',
    slowNeverFinished: 'never finished',
    slowOtherSite: 'another site, so it does not fail the run',
    glossaryTitle: 'Glossary',
    glossaryNoPrint: 'The glossary does not print.',
    /** The change since the previous run (D337). */
    previousTitle: 'Since the previous run',
    /** `how` is how the run was picked; `command` is the command of both runs (a site's run is the previous one of the same command). */
    previousRun: (ref: string, how: 'group' | 'command-and-base-url', command = 'run') =>
      `Compared with run ${ref}, the previous ${how === 'group' ? 'run of this group' : `${command} of this site`}`,
    previousSummary: ({ compared, worse, newPages, gonePages }: { compared: number; worse: number; newPages: number; gonePages: number }) => {
      const lead =
        compared === 0
          ? 'No check is in both runs, so none could be compared.'
          : `Of ${plural(compared, 'check')} in both runs, ${worse === 0 ? 'no check' : worse} got slower or heavier than the limits.`;
      // "not in" and not "new" or "gone": a run that did not visit every page (`run --changed`) has the others of the earlier run left over
      const added = newPages === 0 ? '' : ` ${newPages} ${newPages === 1 ? 'check is' : 'checks are'} not in the earlier run.`;
      const removed = gonePages === 0 ? '' : ` ${gonePages} ${gonePages === 1 ? 'is' : 'are'} not in this run.`;
      return `${lead}${added}${removed}`;
    },
    previousMore: (n: number) => `and ${n} more that got slower or heavier than the limits`,
    previousLcp: (now: string, up: string) => `LCP ${now}, up ${up}`,
    previousTransfer: (now: string, up: string) => `transfer ${now}, up ${up}`,
    previousNone: {
      'no-earlier-run': `No earlier run of this group or site was found in the ${PREVIOUS_SCAN_FOLDERS} newest run folders.`,
      'outside-runs-dir': 'This run folder is outside the runs directory, so no earlier run was looked for.',
      unreadable: 'The earlier run could not be read.',
      'no-pages': 'No page of this run was measured, so there is nothing to compare.',
    },
  },

  network: {
    title: 'Network problems',
    intro:
      'Only requests that went wrong are listed: a request that failed, a call or request that was slow, or a page that is heavy. Everything else is in the total. A request that the browser cancelled is not a failure and is listed apart, at the end.',
    suppressed: 'allowed on purpose',
    slowApi: (took: string, limit: string) => `took ${took} (the limit for a call is ${limit})`,
    heavy: (transferred: string, limit: string) => `${transferred} transferred (the limit is ${limit})`,
    /** `requests` is the count already written with its thousands separators (`3,707`). */
    totals: (checks: number, requests: string, moved: string) => `${plural(checks, 'check')} made ${requests} ${requests === '1' ? 'request' : 'requests'} and moved ${moved}.`,
    /** The totals of a run whose request logs hold no size. */
    totalsNoSize: (checks: number, requests: string) => `${plural(checks, 'check')} made ${requests} ${requests === '1' ? 'request' : 'requests'}.`,
    /** The three limits are the run's own (`perf.slowApiMs`, `perf.slowWarnMs`, `perf.slowFailMs`), each as a time such as `1.2 s`. */
    limits: (slowApi: string, warn: string, fail: string) =>
      `Limits used: a call over ${slowApi} is a tip; a request over ${warn} warns and over ${fail} fails the run.`,
    clear: 'No request went wrong.',
    kind: { failed: 'Failed call', 'slow-api': 'Slow call', 'slow-request': 'Slow request', 'heavy-page': 'Heavy page' },
    /** A page pass whose failed calls the summary does not list. */
    failedNone: (n: number) => `${plural(n, 'call')} failed`,
    /** Why the failed-requests check does not list a failed request (F4). Another check may list its address. */
    leftOut: {
      otherCall: 'The failed-requests check does not count it: it went to another site that is not one of your apiOrigins.',
      otherSite: 'The failed-requests check does not count it: of another site it counts only scripts and stylesheets, so an image, a font or an analytics request is not reported.',
      unlisted: 'The failed-requests check did not list it. Usual causes: the page asked for it ahead of time (a prefetch), or it failed after the page was checked.',
      checkOff: 'The failed-requests check did not run, so it lists no failed request.',
    },
    /** The same in a few words, for the list of a page's failed requests, which can hold many. */
    leftOutShort: {
      otherCall: 'Not counted: not one of your apiOrigins.',
      otherSite: "Not counted: another site's file.",
      unlisted: 'Not listed: maybe a prefetch.',
      checkOff: 'Not listed: the check was off.',
    },
    /** The summary of the fold of a failed row, when every failed request of the pass is in it. */
    showFailed: (n: number) => (n === 1 ? 'Show the failed request' : `Show the ${n.toLocaleString('en-US')} failed requests`),
    /** The same, when the list is cut. */
    showSomeFailed: (shown: number, total: number) => `Show ${shown.toLocaleString('en-US')} of the ${total.toLocaleString('en-US')} failed requests`,
    failedLabel: (route: string, viewport: number) => `Failed requests of ${route} at ${viewport} px`,
    moreInFile: (n: number) => `and ${n.toLocaleString('en-US')} more in the file`,
    moreInFiles: (n: number) => `and ${n.toLocaleString('en-US')} more in the request files`,
    cancelledLine: (n: number) =>
      `${n.toLocaleString('en-US')} ${n === 1 ? 'request was' : 'requests were'} cancelled by the browser. This is not a failure.`,
    cancelledLabel: 'Cancelled requests',
    column: { page: 'Page', method: 'Method', address: 'Address', type: 'Type', status: 'Status or browser error', reason: 'Reason', time: 'Time', size: 'Size' },
    notRecorded: 'not recorded',
    log: 'All requests of this page (JSON file)',
    noSummary: 'No request-log summary is available for this report.',
    noSummaryWhy: 'The summary is computed from the files in requests/ when the report is written; this report was written without them.',
    notAnalyzedTitle: 'Not analyzed',
    /** The words after the route of a page pass with no usable request log. */
    notAnalyzed: (viewport: number, reason: string) => `at ${viewport} px: ${reason}`,
  },

  /** The AI review tab. */
  review: {
    title: 'AI review of pages',
    notRecorded:
      'Nothing recorded whether a review ran. The run was made without the smokejumper skill, or before 0.3. To add one, ask your coding agent to review this run.',
    who: 'Who runs it: with the smokejumper skill, your coding agent runs it after every QA run, once you said yes at the start. Without the skill, run smokejumper review yourself and your coding agent answers the pack.',
    looks: 'What it looks at: the screenshots and text of up to 25 routes and the start page, problems first. Every route left out is named below.',
    difference: 'How it differs from the Anomalies tab: this tab looks at pages; that tab looks at numbers.',
    ran: (n: number) => `An AI reviewed the pages and made ${plural(n, 'suggestion')}. They are advice and never fail the run.`,
    ranEmpty: 'An AI reviewed the pages and found nothing to suggest.',
    ranNothingNew: 'An AI reviewed the pages and found nothing new to suggest.',
    known: (n: number) => `Reported by an earlier review, not checked again here (${n})`,
    knownRun: (run: string) => `run ${run}`,
    gone: (n: number) => `No longer there, says the reviewer (${n})`,
    /** `reason` is the `reviewStatus.reason` kept by a judge-only ingest; only a person's refusal is named, and with no reason nothing is claimed. */
    judgeOnly: (reason?: 'unattended' | 'declined') => `The spec rules were judged by an AI, but the pages were not reviewed${reason === 'declined' ? ' (declined)' : ''}.`,
    notRunUnattended:
      'Nobody was there to say yes to sending page screenshots and text to a model, so the review did not run. It never runs unattended.',
    notRunDeclined: 'A person was asked and said no, or did not answer, so the review did not run.',
    model: (model: string) => `Reviewer: ${model}`,
    economy: 'Economy level: a small model read the pages and the pictures. It finds fewer faults than the thorough level.',
    loss: 'What the visitor loses:',
    smallThings: (n: number) => `Small things (${n})`,
    onlySmall: 'Every finding of this review is a small thing: they are under the line at the end of this tab.',
    coverageTitle: 'What the AI looked at',
    coverageHint: "Two different facts: what the AI was offered, and what it says it reviewed. The second is the reviewer's own word.",
    /** `urls` is shown only when it is more than the routes; `widths` are the screen sizes the AI was offered. */
    offered: (routes: number, urls: number, widths: readonly number[]) =>
      `Offered: ${plural(routes, 'route')}${urls > routes ? ` (${plural(urls, 'URL')})` : ''}${widths.length > 0 ? ` at ${widths.join(', ')} px` : ''}`,
    reviewedCount: (routes: number, urls: number) =>
      `Reviewed (reported by the reviewer): ${plural(routes, 'route')}${urls > routes ? ` (${plural(urls, 'URL')})` : ''}`,
    notReported: (routes: readonly string[]) => `Offered but not reported as reviewed: ${listOf(routes.length, 'route', routes)}`,
    /** `more` routes beyond the named ones are counted and not named (the report keeps at most 200 names). */
    leftOut: (routes: readonly string[], more = 0) =>
      `Left out of the pack: ${plural(routes.length + more, 'route')} (${routes.join(', ')}${more > 0 ? `${routes.length > 0 ? ', ' : ''}and ${more} more` : ''})`,
    /** The count a coverage line starts with: routes, and the URLs they stand for when that is more. */
    routes: (routes: number, urls: number) => `${plural(routes, 'route')}${urls > routes ? ` (${plural(urls, 'URL')})` : ''}`,
    atWidths: (widths: readonly number[]) => `at ${widths.join(', ')} px`,
    /** Picture jobs that nobody read for this run; `runs` are those they were read in. */
    storedAnswers: (jobs: number, runs: readonly string[]) =>
      `Not read again: ${plural(jobs, 'picture job')} showed what an earlier run showed, so the answer given then was used (run ${runs.join(', ')})`,
    unchanged: (routes: readonly string[]) => `Not read again, because an earlier review read the same pictures and text: ${listOf(routes.length, 'route', routes)}`,
    notReviewable: (routes: readonly string[]) => `Could not be reviewed: ${listOf(routes.length, 'route', routes)}`,
  },

  /** The Anomalies tab: what the scan of the code flagged (D406), then what an AI said about the numbers. */
  anomalies: {
    title: 'Anomalies in the numbers',
    who: 'What runs by itself: a scan at the end of every run, crawl and baseline. It is code, uses no AI and costs nothing.',
    looks: 'What the scan reads: the request logs and timings of this run, on your computer. It sends nothing anywhere.',
    ai: 'What does not run by itself: an AI explaining these numbers. Your agent can do that with smokejumper analyze, only after you agree, because request paths and screenshots go to its model.',
    difference: 'How it differs from AI review: this tab looks at numbers; AI review looks at pages.',
    passes: (n: number) => `Read the numbers of ${plural(n, 'page visit')}.`,
    tooFew: 'Pages were not compared with each other: that needs 5 pages at one screen width.',
    compared: (ref: string) => `Compared with the earlier run ${ref}.`,
    notCompared: (why: string) => `Not compared with an earlier run: ${why}.`,
    itemsTitle: 'What the scan flagged',
    hints: 'These are hints to look at. They never fail the run.',
    /** The screen sizes of a row, and the start of a sentence that only some of them say. */
    widths: (list: readonly number[]) => `${listed(list)} px`,
    atWidths: (list: readonly number[]) => `At ${listed(list)} px: `,
    countOnly: 'This report holds the count only. To add the list, run smokejumper analyze --print on this run.',
    firstOf: (shown: number, all: number) => `The table covers the first ${shown} of ${all} flagged numbers. To see them all, run smokejumper analyze --print on this run.`,
    column: { what: 'What stands out', page: 'Page', width: 'Screen width', measured: 'What was measured', against: 'Compared with' },
    kind: {
      'outlier-transfer': 'Much heavier than your other pages',
      'outlier-transfer-low': 'Much lighter than your other pages',
      'outlier-requests': 'Many more requests than your other pages',
      'outlier-requests-low': 'Far fewer requests than your other pages',
      'outlier-lcp': 'Main content shows later than on your other pages',
      'outlier-latency': 'A request is slower than it usually is',
      'regression-transfer': 'Heavier than in the earlier run',
      'regression-lcp': 'Main content shows later than in the earlier run',
      'endpoint-new': 'Makes a request the earlier run did not',
      'endpoint-gone': 'No longer makes a request the earlier run made',
      'status-mix': 'Request errors changed since the earlier run',
      redirect: 'Redirects before it loads',
      'repeated-data': 'Asks for the same data more than once',
      'slow-body': 'An answer is slow to arrive',
      'uncached-files': 'Files a browser is not told to keep',
      'failed-images': 'Images that do not load',
      'slow-server': 'The server or network is slow to answer',
    },
    otherPages: 'the other pages of this run at the same width',
    sameRequest: 'the same request on the other page visits of this run',
    ownLoad: 'nothing: one load of this page shows it',
    earlierRun: (ref: string) => `the earlier run ${ref}`,
    anEarlierRun: 'an earlier run',
    /** Why a report holds no scan. */
    why: {
      noPages: 'The run visited no page, so there was nothing to scan.',
      allSkipped: 'Every page was skipped, so there was nothing to scan.',
      allRefused: 'The site refused the pages of this run, so there was nothing to scan.',
      allRedirected: 'Every page redirected, as its spec expects, so no request log was kept to scan.',
      noLog: 'No page of this run has a request log that could be read, so there was nothing to scan.',
      missing: 'This report holds no scan: an earlier version made it, or the scan could not finish. To make it, run smokejumper analyze --print on this run.',
    },
  },

  /** One line per AI state, used on Overview, Routes and both AI tabs. */
  ai: {
    badge: 'AI',
    notRun: (reason: 'unattended' | 'declined') => (reason === 'unattended' ? 'not run (no one to approve sending pages)' : 'not run (declined)'),
    notRecorded: 'not run (no review was recorded for this run)',
    judgeOnly: 'spec rules judged, pages not reviewed',
    inPack: 'in the AI review pack',
    reviewed: 'reviewed (reported by the reviewer)',
    noCoverage: 'routes covered: not recorded',
    lineRan: (reviewed: number, offered: number, suggestions: number) =>
      `${reviewed} of ${plural(offered, 'route')} reviewed, ${plural(suggestions, 'suggestion')}`,
    /** The reviewer gave no list of what it looked at: only what the pack held is said. */
    lineRanPack: (offered: number, suggestions: number) => `${plural(offered, 'route')} in the pack, ${plural(suggestions, 'suggestion')}`,
    lineRanEmpty: (reviewed: number, offered: number) => `${reviewed} of ${plural(offered, 'route')} reviewed, nothing to suggest`,
    lineRanEmptyPack: (offered: number) => `${plural(offered, 'route')} in the pack, nothing to suggest`,
    /** A review with no stored coverage. */
    lineNoCoverage: (suggestions: number) => `${suggestions === 0 ? 'nothing to suggest' : plural(suggestions, 'suggestion')}; routes covered: not recorded`,
  },

  /** The user's own instructions (D595) and the usability ideas (D596) of the AI review. */
  own: {
    beside: 'Your instruction:',
    title: 'Your instructions',
    intro: "Your words, from the config and the specs. What came of each is the AI reviewer's word, and none of it fails a run.",
    result: { broken: 'Broken', holds: 'Checked, it holds', unsure: 'Could not be judged', unanswered: 'Not checked' },
    only: 'only',
    ideasTitle: 'Usability ideas',
    ideasIntro: 'What could make a page easier to use. Not problems: they are in no count and never fail a run.',
    noIdeas: 'The AI reviewer had no usability idea for these pages.',
    onPage: 'On the page:',
    change: 'One change:',
    ideasCount: (n: number) => plural(n, 'usability idea'),
    notProblems: ', not problems.',
  },

  analysis: {
    nothingOdd: 'code found nothing odd',
    /** `atLeast`: the report lists a part of the flags, so there may be more rows than it can count. */
    flagged: (n: number, atLeast = false) => `code flagged ${atLeast ? 'at least ' : ''}${plural(n, 'thing')} to look at; the AI was not asked`,
    analysed: (odd: number) => `an AI looked at the flagged numbers and found ${plural(odd, 'odd thing')}`,
    notComputed: 'not computed for this run',
  },

  /**
   * What the spec fields of a route say (D336). "changed", never "reviewed": the date is the day an AI refresh last wrote the spec,
   * and a spec the AI looked at and found right keeps its old date (docs/specs.md).
   */
  specs: {
    refresh: ({ total, fresh, stale, never }: { total: number; fresh: number; stale: number; never: number }) =>
      `${plural(total, 'spec')}: ${fresh} last changed by an AI refresh in the ${REVIEWED_STALE_DAYS} days before this run, ${stale} longer ago, ${never} never.`,
    criticality: { high: 'High criticality', low: 'Low criticality' },
    summaryCut: 'The summary is cut here; the spec file holds all of it.',
    /** `who` is the harness of the refresh, else its model, else nothing; the date is the day an AI refresh last wrote the spec. */
    reviewedOn: (at: string, who: string | undefined) => `last changed by an AI refresh on ${at}${who === undefined ? '' : ` (${who})`}`,
    reviewedLongAgo: (at: string, days: number) => `last changed by an AI refresh on ${at}, ${plural(days, 'day')} before this run`,
  },

  /** How the run was made: the crawl's sign-in, the commit, the app version, the tool. */
  run: {
    label: {
      started: 'Run started', duration: 'Took', baseUrl: 'Address', mode: 'Command', widths: 'Screen sizes', signIn: 'Sign-in',
      commit: 'Commit', branch: 'Branch', dirty: 'Uncommitted changes', notCompared: 'Not compared', git: 'Git', app: 'App', tool: 'Made by',
      configFile: 'Config file', excluded: 'Routes left out', ignored: 'Findings ignored', changed: 'Settings changed', checksOff: 'Checks switched off',
    },
    crawlAuth: (key: string) => `crawled signed in as "${key}"`,
    commit: (short: string, branch: string | null) => (branch === null ? `commit ${short} (detached)` : `commit ${short} on ${branch}`),
    dirty: (changedFiles: number | null) =>
      changedFiles === null
        ? 'dirty: files were not committed when this run was made'
        : `dirty: ${changedFiles === 1 ? '1 file was' : `${changedFiles} files were`} not committed when this run was made`,
    /** git-lfs files that read modified and were not compared (`run.git.notCompared`, at least 1). */
    notCompared: (count: number) => `${count === 1 ? '1 git-lfs file was' : `${count} git-lfs files were`} not compared`,
    /** The commit was read and the uncommitted changes were not. p6 writes `timeout`, `error`, `index-flags` and `filters` here; any other value, or none, gives the sentence with no reason. */
    dirtyUnknown: (reason: GitReason | undefined) => {
      const why = reason === undefined ? undefined : DIRTY_UNKNOWN[reason];
      return why === undefined ? 'uncommitted changes were not checked' : `uncommitted changes were not checked: ${why}`;
    },
    /** `run.git` is null: one sentence per reason, and the `error` one when a hand-edited report gives none. */
    gitUnknown: (reason: GitReason | undefined) => GIT_UNKNOWN[reason ?? 'error'],
    app: (version: string, source: AppVersionSource) =>
      source === 'ai' ? `app version ${version} (${appSourceLabel(source)})` : `app version ${version} (from ${appSourceLabel(source)})`,
    tool: (version: string) => `smokejumper ${version}`,
  },

  /**
   * "How this run was set up", on the Overview (v0.4): the facts that are always on screen, and under one expander every setting,
   * the routes left out, the flags, the names of the environment variables and the git status.
   */
  setup: {
    title: 'How this run was set up',
    /** Only a setting in the state `changed` counts: baseURL and concurrency are always `set`, and are no change. */
    changed: (n: number) => (n === 0 ? 'none' : plural(n, 'setting')),
    uncommitted: (files: number | null) => (files === null ? 'files not committed' : `${plural(files, 'file')} not committed`),
    cleanShort: 'no uncommitted changes',
    unchecked: 'changes not checked',
    widthsOnly: (widths: readonly number[]) => `${widths.join(', ')} px`,
    /** A report may keep no path (a crawl of another address), so no path is not said to be no match. */
    excluded: (patterns: number, paths: number) => (paths === 0 ? plural(patterns, 'pattern') : `${plural(patterns, 'pattern')}, ${plural(paths, 'path')}`),
    ignored: (n: number) => `${plural(n, 'finding')}: show ${n === 1 ? 'it' : 'them'}`,
    changeFile: 'To change a setting, edit',
    changeNoFile: 'To change a setting, add it to a smokejumper config file (npx smokejumper init writes one).',
    printShows: 'To see every setting and its default, run',
    allSummary: (n: number) =>
      n === 0 ? 'Show the rest of the setup' : `Show ${n === 1 ? 'the 1 setting' : `all ${n} settings`}, the flags, variables and uncommitted files`,
    heading: { config: 'Settings', excluded: 'Left out of the run', flags: 'Flags', env: 'Environment variables', git: 'Git status' },
    group: {
      pages: 'Pages and screens', checks: 'Checks', speed: 'Speed limits', access: 'Sign-in and access', model: 'AI model',
      files: 'Files and folders', run: 'Run', other: 'Other',
    },
    word: { on: 'on', off: 'off', none: 'none' },
    defaultIs: 'Default:',
    defaultNotRecorded: 'Default: not recorded in this report',
    atDefaultNotPrinted: (n: number) => `${n} more at ${n === 1 ? 'its' : 'their'} default ${n === 1 ? 'is' : 'are'} not printed.`,
    excludedPatterns: 'Patterns',
    excludedPaths: 'Paths they matched',
    excludedByQuery: (links: number) => `${plural(links, 'link')} left out by their query (crawl.excludeQuery)`,
    /** `openRunFolder` of the CLI reads git for neither of the two crawls named here (`packages/cli/test/report-setup-copy.test.ts` holds the claim). */
    gitNone: "This report holds no git facts. A crawl of an address that is not the project's baseURL, and a crawl with no config file of its own, do not record the git status.",
    detached: 'none (detached HEAD)',
    clean: 'No uncommitted changes.',
    filesNotRecorded: 'This report says how many files were not committed, and not which.',
    /** Past the first 30, or outside the folder of the config (a larger repository holds files that are not the project's): never named. */
    more: (n: number) => `and ${n} more, not listed`,
    /** For a report that counts the files and names none: "and N more" would follow nothing. */
    noneListed: (n: number) => (n === 1 ? '1 file, not listed by name' : `${n} files, none listed by name`),
    /** The word beside the two status characters of a file; a state is never told by a colour alone. */
    fileState: {
      modified: 'modified', typeChanged: 'type changed', added: 'added', deleted: 'deleted', renamed: 'renamed', copied: 'copied',
      untracked: 'untracked', ignored: 'ignored', conflict: 'conflict', unknown: 'unknown status',
    },
    noRecord: 'This report holds no record of the config, the flags or the environment variables.',
    configNotRecorded: 'Not recorded in this report',
    noConfigFileDefaults: 'No config file: the defaults',
    noConfigFile: 'No config file',
    /** A crawl of another site leaves the file name out on purpose, so "No config file" could be false there. */
    configNotNamed: "Not named: a crawl of an address that is not the project's baseURL does not record it",
    /** `set` is a value this run used that has no fixed default (the address, the machine's concurrency), set in the config or not. */
    stateKey: 'changed: not the default. set: the value this run used; it has no fixed default. default: not changed.',
    state: { default: 'default', changed: 'changed', set: 'set' },
    emptyValue: 'empty',
    flagsNone: 'No flags were given.',
    envNone: 'No environment variable changed the run.',
  },

  /** The Compare tab, the trends on Performance and the tab count (v0.4), in `copy-compare.ts`. */
  compare: COMPARE_COPY,

  /** The "i" hint under the heading of each panel. */
  hint: {
    label: 'About this section',
    fix: 'What costs a visitor most comes first. Each says where it is and what to do. Only a Must fix fails the run; what is marked AI is a suggestion of a model.',
    fixSuggest: 'Nothing fails the run. What costs a visitor most comes first; what is marked AI is a suggestion of a model.',
    site: 'Problems that one change can mend on many pages, or that the server causes. Each is also on Findings.',
    kind: 'The problems counted by kind, so you see where trouble clusters. A problem on three routes counts once here, as in the header. Each row opens Findings.',
    route: 'The routes with the most problems. A problem on three routes counts once on each of the three. Counts only; the findings are on Findings.',
    limits: 'Things that stopped this run from looking at everything. Read these before you trust a green result.',
    ai: 'Two optional AI steps. Neither changes pass or fail. Each says whether it ran, and what it covered.',
    aiSummary: 'An AI agent wrote these lines after it read the report. They can be wrong, and they do not change pass or fail. The numbers and links behind each line come from the report.',
    details: 'The config file, the screen sizes, the code and the settings of this run.',
    findings: 'Every finding, grouped by how urgent it is. A group of the same problem on several URLs is one item.',
    journeys: 'Scripted sequences of clicks and whether they worked.',
    perfVerdict: 'Did anything go over a limit, and how many tips are there. The counts match Findings.',
    slow: (warn: string | undefined) => `Pages and requests that took longer than ${warn ?? 'the warn limit'}. A slow request sits under the page load it belongs to.`,
    vitals: "How fast the pages feel to a visitor, using Google's limits for a good page.",
    network: 'Only the requests that went wrong. The total shows how much was fine.',
    analysisStatus: 'Whether code found odd numbers, and whether an AI was asked about them.',
    reviewStatus: 'Whether an AI looked at the pages, and why or why not.',
    reviewCoverage: 'Which routes the AI was offered and which it says it reviewed.',
    reviewItems: 'What the AI suggested. These have their own scale and never fail the run.',
    reviewInstructions: 'Each of your own instructions, and what the AI found of it.',
    reviewIdeas: 'What the AI would change to make the pages easier to use.',
    analysisItems: 'Numbers an AI judged odd, with the reason.',
    scanItems: 'What the code found unusual in the numbers, without AI. Each row is a place to look.',
    notAnalyzed: 'Page passes whose request log could not be read, so the Network tab cannot say anything about them.',
    judgments: 'Verdicts on the rules of your specs, from the judge step of the run. Advisory; they never fail the run.',
    drafts: 'Each draft says how it was made. A skeleton is a starting point written by code from the page, not AI output; a model draft was written by your coding agent. Check a draft before you approve it.',
    impact: 'Which specs this change touches, and why they were picked.',
    warnings: 'Things the run noticed that did not stop it.',
    newRoutes: 'Routes the crawl found that no spec covers yet.',
    audits: 'Advice from the speed audits, one row per audit. They are suggestions and never fail the run.',
    budgets: 'The limits your specs set for a route, against what was measured.',
    lighthouse: 'One Lighthouse run per route. Scores vary between runs, and they never fail the run.',
    previous: 'Pages that got slower or heavier than the limits since the previous run. A small change is not listed.',
    /** The same panel when the page also lists the pages that got faster (a comparison against the same run is in the page). */
    previousFaster: 'Pages that got slower or heavier than the limits since the previous run, then the pages that got faster. A small change is not listed.',
  },
} as const;

const GIT_UNKNOWN: Record<GitReason, string> = {
  'not-a-repo': 'not a git repository',
  'no-git': 'git was not found',
  'no-commit': 'the repository has no commit yet',
  timeout: 'git did not answer in time',
  error: 'git could not be read',
  // p6 writes these two beside `dirty: null` (the commit is known), never with `git: null`; a `Record`, so a new reason does not compile without a sentence
  'index-flags': 'git does not report edits to some files',
  filters: 'git-lfs files cannot be compared',
};

/** Why the uncommitted changes were not checked, for the reasons p6 writes beside `dirty: null`; the other reasons give no clause. */
const DIRTY_UNKNOWN: Partial<Record<GitReason, string>> = {
  timeout: 'git did not answer in time',
  error: 'git could not be read',
  'index-flags': 'a file is marked so that git does not report edits to it',
  filters: 'the changed files use git-lfs, which is not compared',
};

interface RuleCopy {
  title: string;
  todo: string;
}

/** One title and one "What to do" sentence for every source; a `Record`, so a new source does not compile without them. */
const SOURCES: Record<Finding['source'], RuleCopy> = {
  overflow: {
    title: 'Content does not fit the screen',
    todo: 'Make the content fit the screen width. Let a wide table scroll inside its own box and give long text or images a maximum width.',
  },
  'duplicate-requests': {
    title: 'The same request is sent twice',
    todo: 'Find the code that sends this request twice (often two components, or an effect that runs again) and send it once.',
  },
  console: {
    title: 'An error shows in the browser console',
    todo: 'Open the page, read the error and its line in the console, and fix the code that throws it.',
  },
  'failed-requests': {
    title: 'A request failed',
    todo: 'Fix the address, the server error or the missing file that caused it, or allow the failure in the spec if it is expected.',
  },
  // its sentence is that of `a11yTodo`, which reads the finding
  a11y: { title: 'Accessibility problem', todo: a11yTodo(undefined, {}) },
  'broken-links': { title: 'A link leads nowhere', todo: 'Fix the link address or add the missing page.' },
  perf: { title: 'Speed tip', todo: 'Read the tip and decide whether the page needs the change. A tip does not fail the run.' },
  vitals: {
    title: 'A speed measure is over its limit',
    todo: 'Open the Performance tab for the value and its limit, then fix the largest cause on that route.',
  },
  security: { title: 'Security tip', todo: 'Read the finding, then fix it on the server or in the page. A leaked secret also needs a new key.' },
  layout: {
    title: 'Something covers or runs into something else',
    todo: 'Open the page at that width and look. If a box hides a button or a text, or one block runs into the next, change its size or place. A tip does not fail the run.',
  },
  content: {
    title: 'Something is wrong with the text of the page',
    todo: 'Open the page and read what the finding names, then fix the text or what fills it in. A tip does not fail the run.',
  },
  'page-basics': {
    title: 'A page lacks something every page should have',
    todo: 'Add what the finding names to the head of the page. A tip does not fail the run.',
  },
  'outside-links': {
    title: 'A link to another site is dead',
    todo: 'Open the address in a browser, then correct the link or remove it. A tip does not fail the run.',
  },
  keyboard: {
    title: 'Something does not work with the keyboard',
    todo: 'Use the page with the Tab key alone and fix what the finding names. A tip does not fail the run.',
  },
  flow: {
    title: 'A user journey broke',
    todo: 'Repeat the journey by hand at the step that failed, then fix the page or update the step in the spec.',
  },
  page: {
    title: 'The page could not be checked',
    todo: 'Fix what blocks the page (sign-in, address, server) and run again. Nothing was checked on it.',
  },
};

/** The most characters of a title taken from the report: axe's help text is a short sentence. */
const TITLE_MAX = 80;

/** The rules that have a sentence of their own, keyed `<source>/<rule>`: the four page kinds, the accessibility titles, the security rules and the perf rules. */
const RULES = new Map<string, RuleCopy>([
  ...A11Y_RULES.map(([rule, title, todo]) => [`a11y/${rule}`, { title, todo }] as [string, RuleCopy]),
  ['layout/covered', { title: 'Something covers this content', todo: 'Open the page at that width, then move the box, make it smaller or let it be closed, so what is under it can be read and pressed. A tip does not fail the run.' }],
  ['layout/empty', { title: 'The page shows nothing for the data it got', todo: 'Check whether the empty answer is right. When it is, say so on the page, with a way on. When it is not, look at the call. A tip does not fail the run.' }],
  ['layout/spills', { title: 'Content runs into the next block', todo: 'Give the block room for what it holds: let it grow or wrap, and drop a fixed height. A tip does not fail the run.' }],
  ['content/raw-value', { title: 'A value is missing from the text', todo: 'Find where this text gets its value, and show a fallback or nothing when there is none. A tip does not fail the run.' }],
  ['content/placeholder-text', { title: 'Placeholder text is still on the page', todo: 'Write the real text, or fill the template mark with its value. A tip does not fail the run.' }],
  ['content/translation-key', { title: 'A translation key shows in place of its text', todo: 'Add the text for this key to the language files, and check that the page loads them. A tip does not fail the run.' }],
  ['content/stuck-loading', { title: 'A loader never stops', todo: 'Check what the page waits for: show the result, an empty state or an error, and stop the loader. A tip does not fail the run.' }],
  ['page-basics/missing-title', { title: 'A page has no title', todo: 'Give each page its own <title> that says what is on it. A tip does not fail the run.' }],
  ['page-basics/repeated-title', { title: 'Several pages have the same title', todo: 'Give each page its own <title>, so a visitor can tell the tabs and the history apart. A tip does not fail the run.' }],
  ['page-basics/missing-description', { title: 'No description for search results', todo: 'Add <meta name="description"> with a sentence about the page. A tip does not fail the run.' }],
  ['page-basics/missing-lang', { title: 'The page does not say its language', todo: 'Set the lang attribute on <html>, such as <html lang="en">. A tip does not fail the run.' }],
  ['page-basics/missing-icon', { title: 'The site has no icon', todo: 'Add <link rel="icon">, or serve /favicon.ico. A tip does not fail the run.' }],
  ['page-basics/missing-link-preview', { title: 'A shared link shows no preview', todo: 'Add the og:title and og:image tags named in the finding. A tip does not fail the run.' }],
  ['outside-links/dead-link', { title: 'A link to another site is dead', todo: 'Open the address in a browser, then correct the link or remove it. A tip does not fail the run.' }],
  ['keyboard/unreachable', { title: 'The keyboard cannot reach this control', todo: 'Make it a button or a link, or give it tabindex="0" and let Enter do what a click does. A tip does not fail the run.' }],
  ['keyboard/invisible-focus', { title: 'Keyboard focus cannot be seen here', todo: 'Give it a focus style that shows, such as an outline under :focus-visible. A tip does not fail the run.' }],
  ['keyboard/focus-trap', { title: 'The Tab key gets stuck', todo: 'Let Tab and Shift+Tab leave this part of the page; only an open dialog may hold them. A tip does not fail the run.' }],
  ['page/unreachable', { title: 'The page did not load', todo: 'Open the address in a browser. Start the server or fix the address, then run again.' }],
  ['page/redirected-offsite', { title: 'The page sent the run to another site', todo: 'If the move is intended, set the spec to the new address. If not, fix the redirect.' }],
  ['page/redirected-to-login', { title: 'The page needs a sign-in the run does not have', todo: 'Give the run a saved sign-in (smokejumper auth), or refresh the saved one if it expired.' }],
  ['page/redirected-elsewhere', { title: 'The page sent the run to another page', todo: 'If the move is intended, update the route in the spec. If not, fix the redirect.' }],
  ['page/wrong-redirect', { title: 'The page did not redirect as its spec expects', todo: 'If the app is right, set redirectsTo in the spec to where the page goes now. If not, fix the redirect.' }],
  ['security/secret-in-url', { title: 'A secret is in a web address', todo: 'Send it in a header or the request body instead, and replace the secret.' }],
  ['security/secret-in-page', { title: 'A secret is in the page', todo: 'Remove it from the page source and replace the secret. Keep keys on the server.' }],
  ['security/secret-in-page:google-api-key', { title: 'Check that this Google API key is restricted', todo: 'A browser key is meant to be visible. In the Google Cloud console, limit it to your site and to the APIs it needs.' }],
  ['security/mixed-content', { title: 'A secure page loads something over http', todo: 'Change the address of the file to https.' }],
  ['security/cookie-flags', { title: 'A cookie is missing safety flags', todo: 'Set HttpOnly, Secure and SameSite on the cookie.' }],
  ['security/missing-headers', { title: 'A safety header is missing', todo: 'Add the header named in the finding in your server or hosting settings.' }],
  ['security/open-cors', { title: "Any site may read this page's data", todo: 'Allow only your own origins, and never together with credentials.' }],
  ['security/server-disclosure', { title: 'The server names its software', todo: 'Remove the version from the X-Powered-By or Server header.' }],
  ['perf/oversized-image', { title: 'An image is bigger than it needs to be', todo: 'Resize the image to the size it is shown at, or serve a smaller copy for small screens.' }],
  ['perf/uncompressed-text', { title: 'Text is sent without compression', todo: 'Turn on gzip or brotli for text responses on the server.' }],
  ['perf/no-cache-static', { title: 'A static file is not cached', todo: 'Send a long Cache-Control on files whose name changes with their content.' }],
  ['perf/large-js', { title: 'A script file is large', todo: 'Split the script, load it only where it is used, or drop what you do not need.' }],
  ['perf/heavy-page', { title: 'The page is heavy', todo: 'Remove or shrink the largest files, and load the rest later.' }],
  ['perf/slow-api', { title: 'A call is slow', todo: 'Look at what the call does on the server; add an index, cache the result, or return less.' }],
  ['perf/render-blocking', { title: 'A file holds up the first paint', todo: 'Load it later (defer a script, inline the key CSS) so the page can draw first.' }],
  ['perf/lazy-offscreen', { title: 'An image far down the page loads at once', todo: 'Add loading="lazy" so it loads when the visitor scrolls near it.' }],
  ['perf/unused-js', { title: 'Most of a script is never used', todo: 'Split the script by page or remove the unused library.' }],
  ['perf/budget-lcp', { title: 'The main content shows later than your budget', todo: 'Make the largest element load first: a smaller image, a faster server reply.' }],
  ['perf/budget-cls', { title: 'The layout jumps more than your budget', todo: 'Give images, ads and embeds a fixed size so nothing moves when they load.' }],
  ['perf/budget-transfer', { title: 'The page moves more data than your budget', todo: 'Remove or shrink the largest files on the route.' }],
  ['perf/budget-requests', { title: 'The page makes more requests than your budget', todo: 'Combine, remove or defer requests you do not need.' }],
  ['perf/slow-load', { title: 'The page takes a long time to load', todo: 'Find the slowest file or call in the request list and fix or defer it.' }],
  ['perf/slow-request', { title: 'A request takes a long time', todo: 'Find out why this call is slow, or add its path to perf.longRequests if it is meant to stay open.' }],
]);

/** The copy of a rule when it has one of its own, else that of its source. */
function copyOf(source: Finding['source'], rule: string | undefined): RuleCopy {
  return (rule === undefined ? undefined : RULES.get(`${source}/${rule}`)) ?? SOURCES[source];
}

/**
 * The title of a finding. `rule` is its `details.ruleId`, or `details.kind` for a page finding; `help` is its `details.help`,
 * used for an accessibility rule that has no words of its own.
 */
export function titleOf(source: Finding['source'], rule?: string, help?: unknown): string {
  const own = rule === undefined ? undefined : RULES.get(`${source}/${rule}`);
  if (own !== undefined) return own.title;
  return source === 'a11y' && typeof help === 'string' && help.trim() !== '' ? cutText(help.trim(), TITLE_MAX) : SOURCES[source].title;
}

/**
 * The "What to do" sentence of a finding; never empty, and an unknown rule gets the sentence of its source. An accessibility
 * sentence also reads the finding's `details`: the colours of a contrast fault, the role of an element, axe's help line.
 */
export function whatToDo(source: Finding['source'], rule?: string, details?: Record<string, unknown>): string {
  return source === 'a11y' ? a11yTodo(rule, details ?? {}) : copyOf(source, rule).todo;
}
