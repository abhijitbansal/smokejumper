import { describe, expect, it } from 'vitest';
import { APP_VERSION_SOURCES, GIT_REASONS } from '@smokejumper/core';
import { CATEGORIES, LEVELS } from '../src/classify';
import { COPY, titleOf, whatToDo } from '../src/html/copy';
import { COMPARE_CALLS, COMPARE_STRINGS } from './copy-compare-rows';

/**
 * The oracle is `.scratch/mocks/copy.md` (Task 5), copied here as literals: that file is not tracked, and a test that parsed
 * it would fail on a clean checkout. Every string and every function of COPY has a row; the two guards at the end fail when
 * COPY gains a sentence that has no row.
 */

/** Every string of COPY, by path. */
const STRINGS: Record<string, string> = {
  'level.must': 'Must fix',
  'level.should': 'Should fix',
  'level.look': 'Worth a look',
  'level.ignored': 'Ignored',
  'category.a11y': 'Accessibility',
  'category.layout': 'Layout',
  'category.errors': 'Errors',
  'category.network': 'Network',
  'category.links': 'Links',
  'category.performance': 'Performance',
  'category.security': 'Security',
  'category.unchecked': 'Could not be checked',

  'shell.legendTitle': 'What the marks mean',
  'shell.legendLong.must': 'Fails the run. Fix these first.',
  'shell.legendLong.should': 'Does not fail the run. Fix these soon.',
  'shell.legendLong.look': 'Low importance. Look when you have time.',
  'shell.legendLong.ignored': 'Hidden on purpose: a spec, the config or ignore.json says so.',
  'shell.legendShort.must': 'Fails the run',
  'shell.legendShort.should': 'Fix soon',
  'shell.legendShort.look': 'Low importance',
  'shell.legendShort.ignored': 'Hidden on purpose',
  'shell.legendAi': 'AI: written by a model, advisory, never fails the run.',
  'shell.scanned': 'Scanned',
  'shell.scannedNone': 'not recorded',
  'shell.runReference': 'Run reference',
  'shell.command': 'Command',
  'shell.modeToggle': 'Night mode',
  'shell.tabsNext': 'Show more tabs',
  'shell.tab.reviewNotRun': 'not run',

  'verdict.incompleteLinks': 'The links of the start page could not be read, so no other page was looked for. Fix the cause and run again.',
  'verdict.incompleteSignIn': 'Every link was sent to another site, so no linked page was checked. The sign-in may be lost: sign in again and run again.',
  'verdict.word.fail': 'Failed',
  'verdict.word.pass': 'Passed',
  'verdict.word.incomplete': 'Incomplete',
  'verdict.failedNamed': 'judged as failed',

  'overview.fixTitle': 'Fix these first',
  'overview.fixTitleSuggestions': 'Suggestions',
  'overview.kindTitle': 'Problems by kind',
  'overview.routeTitle': 'Routes with the most problems',
  'overview.speedLabel': 'Speed',
  'overview.speedNone': 'Not measured: this run did not record a page load time.',
  'overview.allClear': 'Nothing to fix.',
  'overview.kindHead': 'Kind',
  'overview.kindWord.unreachable': 'did not load',
  'overview.kindWord.redirected-offsite': 'sent to another site',
  'overview.kindWord.redirected-to-login': 'needs a sign-in',
  'overview.kindWord.redirected-elsewhere': 'sent to another page',
  'overview.kindWordUnknown': 'was not checked',
  'overview.kindWordRefused': 'refused by the site',
  'specs.criticality.high': 'High criticality',
  'specs.criticality.low': 'Low criticality',
  'specs.summaryCut': 'The summary is cut here; the spec file holds all of it.',
  'run.label.started': 'Run started',
  'run.label.duration': 'Took',
  'run.label.baseUrl': 'Address',
  'run.label.mode': 'Command',
  'run.label.widths': 'Screen sizes',
  'run.label.signIn': 'Sign-in',
  'run.label.commit': 'Commit',
  'run.label.branch': 'Branch',
  'run.label.dirty': 'Uncommitted changes',
  'run.label.notCompared': 'Not compared',
  'run.label.git': 'Git',
  'run.label.app': 'App',
  'run.label.tool': 'Made by',
  'run.label.configFile': 'Config file',
  'run.label.excluded': 'Routes left out',
  'run.label.ignored': 'Findings ignored',
  'run.label.changed': 'Settings changed',
  'overview.secretTitle': 'A secret is exposed',
  'overview.secretLead':
    'Anyone who opens these pages can copy a secret. The run does not fail, but treat the key as leaked: remove it and replace it.',
  'overview.secretLink': 'See where',
  'overview.secretWhat.secret-in-page': 'a key in the page HTML',
  'overview.secretWhat.secret-in-url': 'a key in a web address',
  'overview.limitsTitle': 'What limited this run',
  'overview.aiTitle': 'Did an AI look?',
  'overview.aiReview': 'Review of the pages',
  'overview.aiSuggestTitle': 'AI suggestions (advisory)',
  'hint.aiSummary': 'An AI agent wrote these lines after it read the report. They can be wrong, and they do not change pass or fail. The numbers and links behind each line come from the report.',
  'hint.aiSuggest': 'The strongest things a model saw on the pages. None of them fails the run. All of them are on the Review tab.',
  'overview.aiAnalysis': 'Anomalies in the numbers',

  'findings.title': 'Findings',
  'findings.where': 'Where',
  'findings.why': 'What was seen',
  'findings.request': 'Request',
  'findings.reason': 'Reason',
  'findings.noAddress': 'address not recorded',
  'findings.todo': 'What to do',
  'findings.copy': 'Copy',
  'findings.copied': 'Copied',
  'findings.more': 'More',
  'findings.check': 'Check',
  'findings.severity': 'Importance',
  'findings.target': 'Target',
  'findings.routes': 'Routes',
  'findings.id': 'Id',
  'findings.status': 'Status',
  'findings.address': 'Address',
  'findings.beyond': 'The pictures and files of this page are not on this report page. Look in report.json for the id',
  'ignore.open': 'Ignore',
  'ignore.page': 'On this page only',
  'ignore.everywhere': 'Everywhere',
  'ignore.remove': 'Remove from the list',
  'ignore.listedPage': 'In the list: this page',
  'ignore.listedEverywhere': 'In the list: everywhere',
  'ignore.listedOther': 'In the list: another page',
  'ignore.pageNote': 'This page did not load, so there is nothing to ignore. To leave it out of runs, add it to exclude in the config.',
  'ignore.barTitle': 'Findings to ignore',
  'ignore.countOne': 'finding chosen',
  'ignore.countMany': 'findings chosen',
  'ignore.reason': 'Why ignore them? (required)',
  'ignore.needReason': 'Type a reason to see the command.',
  'ignore.dropped': 'Some characters were left out, so the command is safe to paste.',
  'ignore.explain': 'The page cannot change your project, so paste this in the project’s folder. The next run then lists them under Ignored.',
  'live.hint': 'Or open the report with smokejumper report --live to save from the page.',
  'live.explain': 'Save writes the file smokejumper/ignore.json in your project. Nothing else changes.',
  'live.save': 'Save',
  'live.needReason': 'Type a reason, then save.',
  'live.undo': 'Undo',
  'live.ignored': 'Ignored from the next run',
  'live.everywhere': 'on every page',
  'live.reason': 'Reason',
  'live.savedOne': 'finding saved to',
  'live.savedMany': 'findings saved to',
  'live.removedOne': 'entry removed from',
  'live.removedMany': 'entries removed from',
  'live.effect': 'This takes effect with the next run. Commit the file.',
  'live.gone': 'The server did not answer. Check that smokejumper report --live is still running, then try again.',
  'live.trace': 'trace (open it from the run folder)',
  'picture.show': 'Show the picture',
  'picture.box': 'The box marks the element.',
  'picture.altBox': 'a box round the element',
  'picture.altEdge': 'a dashed line at the right edge of the screen',
  'reviewPicture.screen': 'the first screen',
  'reviewPicture.whole': 'the whole page',
  'reviewPicture.notMarked': 'The review names the picture, not the exact place, so nothing is marked on it.',
  'reviewPicture.showFirst': 'Show the first screen of the page',
  'reviewPicture.notNamed': 'The review names no picture, so the fault may be further down.',
  'findings.widthsAll': 'at every screen size',

  'a11y.title': 'Accessibility',
  'a11y.impact.critical': 'Critical: blocks some people completely',
  'a11y.impact.serious': 'Serious: a major barrier',
  'a11y.impact.moderate': 'Moderate: causes friction',
  'a11y.impact.minor': 'Minor: a small annoyance',
  'a11y.element': 'Element',
  'a11y.html': 'HTML',
  'a11y.help': 'How to fix',

  'routes.title': 'Routes',
  'routes.howTo':
    'Each row is a route: an address pattern such as /products/[id]. Over each picture stand its screen width and whether something is to be fixed there. Open a row for the load times. Routes with a problem come first; the rest are folded.',
  'routes.loadAt': 'Page load at each size',
  'routes.lcpAt': 'Main content shown (LCP) at each size',
  'routes.journeys': 'User journeys',
  'routes.more': 'Details',
  'routes.tags': 'Tags',
  'routes.tagFilter': 'Show only routes with a tag',
  'routes.mark.ok': 'no problem',
  'routes.mark.problem': 'a problem to fix',
  'routes.mark.unchecked': 'could not be checked',
  'routes.mark.skipped': 'skipped, the time ran out',

  'performance.notMeasured': 'not measured',
  'performance.verdictBad': 'A page or request went over the fail limit, so the run fails.',
  'performance.verdictOnce': 'No page was over the fail limit twice. Tips never fail the run.',
  'review.loss': 'What the visitor loses:',
  'review.onlySmall': 'Every finding of this review is a small thing: they are under the line at the end of this tab.',
  'performance.vitalsTitle': 'How fast pages feel',
  'performance.vitalsIntro': 'Each value is the worst over all screen sizes. Open the route on Routes to see every size.',
  'performance.inpNote':
    'INP was not measured. It needs a click or a key press on the page, and a plain page load has none. A user journey that clicks gives a value.',
  'performance.slowTitle': 'Slow pages and requests',
  'performance.slowFails': 'fails the run',
  'performance.slowWarning': 'warning',
  'performance.slowNeverFinished': 'never finished',
  'performance.slowOtherSite': 'another site, so it does not fail the run', // FIXED
  'performance.glossaryTitle': 'Glossary',
  'performance.glossaryNoPrint': 'The glossary does not print.',
  // the change since the previous run (D337); the scan opens up to PREVIOUS_SCAN_FOLDERS (60) run folders and keeps up to 20 runs
  'performance.previousTitle': 'Since the previous run',
  'performance.previousNone.no-earlier-run': 'No earlier run of this group or site was found in the 60 newest run folders.',
  'performance.previousNone.outside-runs-dir': 'This run folder is outside the runs directory, so no earlier run was looked for.',
  'performance.previousNone.unreadable': 'The earlier run could not be read.',
  'performance.previousNone.no-pages': 'No page of this run was measured, so there is nothing to compare.',
  'hint.previous': 'Pages that got slower or heavier than the limits since the previous run. A small change is not listed.',
  'hint.previousFaster': 'Pages that got slower or heavier than the limits since the previous run, then the pages that got faster. A small change is not listed.',
  // the plain names of the vitals, what they mean and Google's limits (Fable F26); TBT is Lighthouse's own limit pair
  'performance.word.good': 'Good',
  'performance.word.needs-work': 'Needs work',
  'performance.word.poor': 'Poor',
  'performance.measuresCaption': "The worst value of each measure over all pages and screen sizes, against Google's limits",
  'performance.cols.measure': 'Measure',
  'performance.cols.meaning': 'What it means',
  'performance.cols.limits': "Google's limits",
  'performance.cols.worst': 'Worst value',
  'performance.cols.verdict': 'Verdict',
  'performance.cols.route': 'Route',
  'performance.cols.url': 'URL',
  'performance.vital.lcp.name': 'LCP: main content shown',
  'performance.vital.lcp.plain': 'How long until the biggest thing on the page (a headline or a picture) is on screen.',
  'performance.vital.lcp.good': '2.5 s',
  'performance.vital.lcp.poor': '4 s',
  'performance.vital.cls.name': 'CLS: layout jumping',
  'performance.vital.cls.plain': 'How much the page moves around while it loads, like a button that slides away as you tap it. No unit.',
  'performance.vital.cls.good': '0.1',
  'performance.vital.cls.poor': '0.25',
  'performance.vital.inp.name': 'INP: reaction to a click',
  'performance.vital.inp.plain': 'How long the page takes to respond after a tap or key press.',
  'performance.vital.inp.good': '200 ms',
  'performance.vital.inp.poor': '500 ms',
  'performance.vital.ttfb.name': 'TTFB: server reply',
  'performance.vital.ttfb.plain': 'How long until the server sends the first byte of the page.',
  'performance.vital.ttfb.good': '0.8 s',
  'performance.vital.ttfb.poor': '1.8 s',
  'performance.vital.tbt.name': 'TBT: page too busy to react',
  'performance.vital.tbt.plain': 'How long the page was too busy to react to a tap or key press while it loaded.',
  'performance.vital.tbt.good': '200 ms',
  'performance.vital.tbt.poor': '600 ms',

  'network.title': 'Network problems',
  'network.intro':
    'Only requests that went wrong are listed: a request that failed, a call or request that was slow, or a page that is heavy. Everything else is in the total. A request that the browser cancelled is not a failure and is listed apart, at the end.',
  'network.suppressed': 'allowed on purpose',
  'network.clear': 'No request went wrong.',
  'network.kind.failed': 'Failed call',
  'network.kind.slow-api': 'Slow call',
  'network.kind.slow-request': 'Slow request',
  'network.kind.heavy-page': 'Heavy page',
  'network.leftOut.otherCall': 'The failed-requests check does not count it: it went to another site that is not one of your apiOrigins.',
  'network.leftOut.otherSite': 'The failed-requests check does not count it: of another site it counts only scripts and stylesheets, so an image, a font or an analytics request is not reported.',
  'network.leftOut.unlisted': 'The failed-requests check did not list it. Usual causes: the page asked for it ahead of time (a prefetch), or it failed after the page was checked.',
  'network.leftOut.checkOff': 'The failed-requests check did not run, so it lists no failed request.',
  'network.leftOutShort.otherCall': 'Not counted: not one of your apiOrigins.',
  'network.leftOutShort.otherSite': "Not counted: another site's file.",
  'network.leftOutShort.unlisted': 'Not listed: maybe a prefetch.',
  'network.leftOutShort.checkOff': 'Not listed: the check was off.',
  'network.log': 'All requests of this page (JSON file)',
  'network.notRecorded': 'not recorded',
  'network.cancelledLabel': 'Cancelled requests',
  'network.column.page': 'Page',
  'network.column.method': 'Method',
  'network.column.address': 'Address',
  'network.column.type': 'Type',
  'network.column.status': 'Status or browser error',
  'network.column.reason': 'Reason',
  'network.column.time': 'Time',
  'network.column.size': 'Size',
  'network.noSummary': 'No request-log summary is available for this report.',
  'network.noSummaryWhy': 'The summary is computed from the files in requests/ when the report is written; this report was written without them.',
  'network.notAnalyzedTitle': 'Not analyzed',

  'review.title': 'AI review of pages',
  'review.notRecorded':
    'Nothing recorded whether a review ran. The run was made without the smokejumper skill, or before 0.3. To add one, ask your coding agent to review this run.',
  'review.who':
    'Who runs it: with the smokejumper skill, your coding agent runs it after every QA run, once you said yes at the start. Without the skill, run smokejumper review yourself and your coding agent answers the pack.',
  'review.looks': 'What it looks at: the screenshots and text of up to 25 routes and the start page, problems first. Every route left out is named below.',
  'review.difference': 'How it differs from the Anomalies tab: this tab looks at pages; that tab looks at numbers.',
  'review.ranEmpty': 'An AI reviewed the pages and found nothing to suggest.',
  'review.ranNothingNew': 'An AI reviewed the pages and found nothing new to suggest.',
  'review.notRunUnattended':
    'Nobody was there to say yes to sending page screenshots and text to a model, so the review did not run. It never runs unattended.',
  'review.notRunDeclined': 'A person was asked and said no, or did not answer, so the review did not run.',
  'review.coverageTitle': 'What the AI looked at',
  'review.coverageHint': "Two different facts: what the AI was offered, and what it says it reviewed. The second is the reviewer's own word.",

  'anomalies.title': 'Anomalies in the numbers',
  'anomalies.who': 'What runs by itself: a scan at the end of every run, crawl and baseline. It is code, uses no AI and costs nothing.',
  'anomalies.looks': 'What the scan reads: the request logs and timings of this run, on your computer. It sends nothing anywhere.',
  'anomalies.ai':
    'What does not run by itself: an AI explaining these numbers. Your agent can do that with smokejumper analyze, only after you agree, because request paths and screenshots go to its model.',
  'anomalies.difference': 'How it differs from AI review: this tab looks at numbers; AI review looks at pages.',
  'anomalies.itemsTitle': 'What the scan flagged',
  'anomalies.hints': 'These are hints to look at. They never fail the run.',
  'anomalies.tooFew': 'Pages were not compared with each other: that needs 5 pages at one screen width.',
  'anomalies.countOnly': 'This report holds the count only. To add the list, run smokejumper analyze --print on this run.',
  'anomalies.column.what': 'What stands out',
  'anomalies.column.page': 'Page',
  'anomalies.column.width': 'Screen width',
  'anomalies.column.measured': 'What was measured',
  'anomalies.column.against': 'Compared with',
  'anomalies.kind.outlier-transfer': 'Much heavier than your other pages',
  'anomalies.kind.outlier-transfer-low': 'Much lighter than your other pages',
  'anomalies.kind.outlier-requests': 'Many more requests than your other pages',
  'anomalies.kind.outlier-requests-low': 'Far fewer requests than your other pages',
  'anomalies.kind.outlier-lcp': 'Main content shows later than on your other pages',
  'anomalies.kind.outlier-latency': 'A request is slower than it usually is',
  'anomalies.kind.regression-transfer': 'Heavier than in the earlier run',
  'anomalies.kind.regression-lcp': 'Main content shows later than in the earlier run',
  'anomalies.kind.endpoint-new': 'Makes a request the earlier run did not',
  'anomalies.kind.endpoint-gone': 'No longer makes a request the earlier run made',
  'anomalies.kind.status-mix': 'Request errors changed since the earlier run',
  'anomalies.kind.redirect': 'Redirects before it loads',
  'anomalies.kind.repeated-data': 'Asks for the same data more than once',
  'anomalies.kind.slow-body': 'An answer is slow to arrive',
  'anomalies.kind.uncached-files': 'Files a browser is not told to keep',
  'anomalies.kind.failed-images': 'Images that do not load',
  'anomalies.kind.slow-server': 'The server or network is slow to answer',
  'anomalies.otherPages': 'the other pages of this run at the same width',
  'anomalies.sameRequest': 'the same request on the other page visits of this run',
  'anomalies.ownLoad': 'nothing: one load of this page shows it',
  'anomalies.anEarlierRun': 'an earlier run',
  'anomalies.why.noPages': 'The run visited no page, so there was nothing to scan.',
  'anomalies.why.allSkipped': 'Every page was skipped, so there was nothing to scan.',
  'anomalies.why.allRefused': 'The site refused the pages of this run, so there was nothing to scan.',
  'anomalies.why.noLog': 'No page of this run has a request log that could be read, so there was nothing to scan.',
  'anomalies.why.missing':
    'This report holds no scan: an earlier version made it, or the scan could not finish. To make it, run smokejumper analyze --print on this run.',

  'ai.badge': 'AI',
  'ai.notRecorded': 'not run (no review was recorded for this run)', // FIXED
  'ai.judgeOnly': 'spec rules judged, pages not reviewed', // FIXED
  'ai.inPack': 'in the AI review pack', // FIXED
  'ai.reviewed': 'reviewed (reported by the reviewer)', // FIXED
  'ai.noCoverage': 'routes covered: not recorded', // FIXED

  'analysis.nothingOdd': 'code found nothing odd', // FIXED
  'analysis.notComputed': 'not computed for this run',

  'hint.label': 'About this section',
  'hint.fix': 'The most urgent things first. Each says where it is and what to do. The full list is on Findings.',
  'hint.fixSuggest': 'Nothing fails the run. These are the most useful suggestions. The full list is on Findings.',
  'hint.kind': 'The problems counted by kind, so you see where trouble clusters. A problem on three routes counts once here, as in the header. Each row opens Findings.',
  'hint.route': 'The routes with the most problems. A problem on three routes counts once on each of the three. Counts only; the findings are on Findings.',
  'hint.limits': 'Things that stopped this run from looking at everything. Read these before you trust a green result.',
  'hint.ai': 'Two optional AI steps. Neither changes pass or fail. Each says whether it ran, and what it covered.',
  'hint.details': 'The config file, the screen sizes, the code and the settings of this run.',
  'hint.findings': 'Every finding, grouped by how urgent it is. A group of the same problem on several URLs is one item.',
  'hint.journeys': 'Scripted sequences of clicks and whether they worked.',
  'hint.perfVerdict': 'Did anything go over a limit, and how many tips are there. The counts match Findings.',
  'hint.vitals': "How fast the pages feel to a visitor, using Google's limits for a good page.",
  'hint.network': 'Only the requests that went wrong. The total shows how much was fine.',
  'hint.analysisStatus': 'Whether code found odd numbers, and whether an AI was asked about them.',
  'hint.reviewStatus': 'Whether an AI looked at the pages, and why or why not.',
  'hint.reviewCoverage': 'Which routes the AI was offered and which it says it reviewed.',
  'hint.reviewItems': 'What the AI suggested. These have their own scale and never fail the run.',
  'hint.analysisItems': 'Numbers an AI judged odd, with the reason.',
  'hint.scanItems': 'What the code found unusual in the numbers, without AI. Each row is a place to look.',
  'hint.notAnalyzed': 'Page passes whose request log could not be read, so the Network tab cannot say anything about them.',
  'hint.judgments': 'Verdicts on the rules of your specs, from the judge step of the run. Advisory; they never fail the run.',
  'hint.drafts':
    'Each draft says how it was made. A skeleton is a starting point written by code from the page, not AI output; a model draft was written by your coding agent. Check a draft before you approve it.',
  'hint.impact': 'Which specs this change touches, and why they were picked.',
  'hint.warnings': 'Things the run noticed that did not stop it.',
  'hint.newRoutes': 'Routes the crawl found that no spec covers yet.',
  'hint.audits': 'Advice from the speed audits, one row per audit. They are suggestions and never fail the run.',
  'hint.budgets': 'The limits your specs set for a route, against what was measured.',
  'hint.lighthouse': 'One Lighthouse run per route. Scores vary between runs, and they never fail the run.',

  // "How this run was set up" on the Overview (v0.4)
  'setup.title': 'How this run was set up',
  'setup.cleanShort': 'no uncommitted changes',
  'setup.unchecked': 'changes not checked',
  'setup.changeFile': 'To change a setting, edit',
  'setup.changeNoFile': 'To change a setting, add it to a smokejumper config file (npx smokejumper init writes one).',
  'setup.printShows': 'To see every setting and its default, run',
  'setup.group.pages': 'Pages and screens',
  'setup.group.checks': 'Checks',
  'setup.group.speed': 'Speed limits',
  'setup.group.access': 'Sign-in and access',
  'setup.group.model': 'AI model',
  'setup.group.files': 'Files and folders',
  'setup.group.run': 'Run',
  'setup.group.other': 'Other',
  'setup.word.on': 'on',
  'setup.word.off': 'off',
  'setup.word.none': 'none',
  'setup.defaultIs': 'Default:',
  'setup.defaultNotRecorded': 'Default: not recorded in this report',
  'setup.excludedPatterns': 'Patterns',
  'setup.excludedPaths': 'Paths they matched',
  'setup.heading.excluded': 'Left out of the run',
  'setup.heading.git': 'Git status',
  'setup.heading.config': 'Settings',
  'setup.heading.flags': 'Flags',
  'setup.heading.env': 'Environment variables',
  'performance.slowNotMeasured': 'Not measured: this run did not record a page load time, so nothing can be said about slow pages.',
  'setup.gitNone': "This report holds no git facts. A crawl of an address that is not the project's baseURL, and a crawl with no config file of its own, do not record the git status.",
  'setup.detached': 'none (detached HEAD)',
  'setup.clean': 'No uncommitted changes.',
  'setup.filesNotRecorded': 'This report says how many files were not committed, and not which.',
  'setup.fileState.modified': 'modified',
  'setup.fileState.typeChanged': 'type changed',
  'setup.fileState.added': 'added',
  'setup.fileState.deleted': 'deleted',
  'setup.fileState.renamed': 'renamed',
  'setup.fileState.copied': 'copied',
  'setup.fileState.untracked': 'untracked',
  'setup.fileState.ignored': 'ignored',
  'setup.fileState.conflict': 'conflict',
  'setup.fileState.unknown': 'unknown status',
  'setup.noRecord': 'This report holds no record of the config, the flags or the environment variables.',
  'setup.configNotRecorded': 'Not recorded in this report',
  'setup.noConfigFileDefaults': 'No config file: the defaults',
  'setup.configNotNamed': "Not named: a crawl of an address that is not the project's baseURL does not record it",
  'setup.noConfigFile': 'No config file',
  'setup.stateKey': 'changed: not the default. set: the value this run used; it has no fixed default. default: not changed.',
  'setup.state.default': 'default',
  'setup.state.changed': 'changed',
  'setup.state.set': 'set',
  'setup.emptyValue': 'empty',
  'setup.flagsNone': 'No flags were given.',
  'setup.envNone': 'No environment variable changed the run.',
  ...COMPARE_STRINGS,
};

/** Every function of COPY: its path, a call with the samples of copy.md, and the sentence it must give. */
const CALLS: ReadonlyArray<readonly [path: string, actual: () => string, expected: string]> = [
  // the stats line of the header: the numbers of the run, one name per thing
  ['shell.stat.urls', () => COPY.shell.stat.urls(1), '1 URL visited'],
  ['shell.stat.urls', () => COPY.shell.stat.urls(60), '60 URLs visited'],
  ['shell.stat.routes', () => COPY.shell.stat.routes(1), '1 route'],
  ['shell.stat.routes', () => COPY.shell.stat.routes(35), '35 routes'],
  ['shell.stat.widths', () => COPY.shell.stat.widths(1), '1 screen size'],
  ['shell.stat.widths', () => COPY.shell.stat.widths(3), '3 screen sizes'],
  ['shell.stat.checks', () => COPY.shell.stat.checks(1), '1 check'],
  ['shell.stat.checks', () => COPY.shell.stat.checks(105), '105 checks'],
  ['shell.stat.must', () => COPY.shell.stat.must(0), '0 Must fix'],
  ['shell.stat.must', () => COPY.shell.stat.must(4), '4 Must fix'],
  ['shell.stat.should', () => COPY.shell.stat.should(2), '2 Should fix'],
  ['shell.stat.took', () => COPY.shell.stat.took('1m 48s'), 'took 1m 48s'],
  ['shell.tab.findings', () => COPY.shell.tab.findings(9), '9 must fix'],
  ['shell.tab.routes', () => COPY.shell.tab.routes(35), '35 routes'],
  ['shell.tab.routes', () => COPY.shell.tab.routes(1), '1 route'],
  ['shell.tab.performance', () => COPY.shell.tab.performance(10), '10 findings'],
  ['shell.tab.performance', () => COPY.shell.tab.performance(1), '1 finding'],
  ['shell.tab.network', () => COPY.shell.tab.network(5), '5 problems'],
  ['shell.tab.network', () => COPY.shell.tab.network(1), '1 problem'],
  ['shell.tab.reviewItems', () => COPY.shell.tab.reviewItems(3), '3 suggestions'],
  ['shell.tab.reviewItems', () => COPY.shell.tab.reviewItems(1), '1 suggestion'],
  ['shell.tab.reviewJudged', () => COPY.shell.tab.reviewJudged(4), '4 judged'],

  ['verdict.failAndUnchecked', () => COPY.verdict.failAndUnchecked(7, 2), '7 problems must be fixed; 2 routes could not be checked'],
  ['verdict.failAndUnchecked', () => COPY.verdict.failAndUnchecked(1, 1), '1 problem must be fixed; 1 route could not be checked'],
  ['verdict.failAndUnchecked', () => COPY.verdict.failAndUnchecked(4, 2, 'URL'), '4 problems must be fixed; 2 URLs could not be checked'],
  ['verdict.mustFixOnly', () => COPY.verdict.mustFixOnly(1), '1 problem must be fixed'],
  ['verdict.mustFixOnly', () => COPY.verdict.mustFixOnly(4), '4 problems must be fixed'],
  ['verdict.uncheckedOnly', () => COPY.verdict.uncheckedOnly(1), '1 route could not be checked'],
  ['verdict.uncheckedOnly', () => COPY.verdict.uncheckedOnly(2), '2 routes could not be checked'],
  ['verdict.uncheckedOnly', () => COPY.verdict.uncheckedOnly(2, 'URL'), '2 URLs could not be checked'],
  ['verdict.passWithSuggestions', () => COPY.verdict.passWithSuggestions(19, 15), 'Nothing must be fixed. 19 suggestions on 15 routes.'],
  ['verdict.passWithSuggestions', () => COPY.verdict.passWithSuggestions(1, 1), 'Nothing must be fixed. 1 suggestion on 1 route.'],

  ['verdict.passClean', () => COPY.verdict.passClean(35), 'Nothing to fix: every check passed on all 35 routes.'],
  ['verdict.passClean', () => COPY.verdict.passClean(1), 'Nothing to fix: every check passed on all 1 route.'],
  ['verdict.incomplete', () => COPY.verdict.incomplete(3, 5), 'The run stopped early: 3 of 5 routes checked. Fix the cause and run again.'],
  ['verdict.incomplete', () => COPY.verdict.incomplete(0, 1), 'The run stopped early: 0 of 1 route checked. Fix the cause and run again.'],
  ['verdict.crashed', () => COPY.verdict.crashed('browser closed'), 'The run stopped early after an error: browser closed.'],
  [
    'verdict.incompleteBecause',
    () => COPY.verdict.incompleteBecause('the budget ran out before the run completed'),
    'The run is incomplete because the budget ran out before the run completed.',
  ],
  ['overview.speedOk', () => COPY.overview.speedOk('1.9 s'), 'Nothing is slow: the slowest page loaded in 1.9 s.'],
  ['overview.speedWarn', () => COPY.overview.speedWarn(1, '6.2 s', '5 s'), 'Slow in places: 1 page or request over 5 s (worst 6.2 s). This does not fail the run.'],
  ['overview.speedWarn', () => COPY.overview.speedWarn(4, '7.0 s', '2.5 s'), 'Slow in places: 4 pages or requests over 2.5 s (worst 7.0 s). This does not fail the run.'],
  ['overview.speedWarn', () => COPY.overview.speedWarn(1, '6.2 s', undefined), 'Slow in places: 1 page or request (worst 6.2 s). This does not fail the run.'],
  ['overview.secretTitleMany', () => COPY.overview.secretTitleMany(2), '2 secrets exposed'],
  ['overview.secretLinkMany', () => COPY.overview.secretLinkMany(12), 'See all 12 on Findings'],
  ['overview.limitTime', () => COPY.overview.limitTime(1, 0), '1 check skipped because the time ran out.'],
  ['overview.limitTime', () => COPY.overview.limitTime(14, 0), '14 checks skipped because the time ran out.'],
  ['overview.limitTime', () => COPY.overview.limitTime(0, 1), '1 user journey skipped because the time ran out.'],
  ['overview.limitTime', () => COPY.overview.limitTime(3, 2), '3 checks and 2 user journeys skipped because the time ran out.'],
  ['overview.fixRest', () => COPY.overview.fixRest(4), 'Show 4 more on Findings'],
  ['verdict.draftJourneys', () => COPY.verdict.draftJourneys(1), '1 journey failed; it is a draft, so it does not count yet.'],
  ['verdict.draftJourneys', () => COPY.verdict.draftJourneys(2), '2 journeys failed; they are drafts, so they do not count yet.'],
  ['verdict.passForDrafts', () => COPY.verdict.passForDrafts(4, true, 9), 'PASS because the 4 specs are drafts: 9 findings would fail an approved spec'],
  ['verdict.passForDrafts', () => COPY.verdict.passForDrafts(1, true, 1), 'PASS because the spec is a draft: 1 finding would fail an approved spec'],
  ['verdict.passForDrafts', () => COPY.verdict.passForDrafts(1, false, 1), 'PASS because 1 spec is a draft: 1 finding would fail an approved spec'],
  ['verdict.ruleFails', () => COPY.verdict.ruleFails(2), 'judged 2 spec rules as failed (advisory)'],
  ['verdict.moreRules', () => COPY.verdict.moreRules(3), 'and 3 more'],
  ['verdict.rulesNotListed', () => COPY.verdict.rulesNotListed(null), 'the report does not list them'],
  ['verdict.rulesNotListed', () => COPY.verdict.rulesNotListed(2), 'the report does not list 2 of them'],
  ['overview.fixCount', () => COPY.overview.fixCount(3, 3), '3'],
  ['overview.fixCount', () => COPY.overview.fixCount(4, 9), '4 of 9'],
  ['overview.standsFor', () => COPY.overview.standsFor(3), 'stands for 3 problems'],
  ['overview.problemOn', () => COPY.overview.problemOn(2), 'Problem 2 on'],
  ['overview.andMore', () => COPY.overview.andMore(2), 'and 2 more'],
  ['overview.moreFromHost', () => COPY.overview.moreFromHost(3), 'and 3 more from this host'],
  ['overview.aiSuggestMark', () => COPY.overview.aiSuggestMark('high', 'medium'), 'high importance · medium confidence'],
  ['overview.whereUrls', () => COPY.overview.whereUrls('/[[...path]]', 8), '/[[...path]] (8 URLs)'],
  ['overview.whereUrls', () => COPY.overview.whereUrls('/[[...path]]', 2), '/[[...path]] (2 URLs)'],
  ['overview.whereUrls', () => COPY.overview.whereUrls('/cart', 1), '/cart'], // one URL: the route alone
  ['overview.speedRequestOnly', () => COPY.overview.speedRequestOnly('2.5 s'), 'Page load: not measured. Slowest request: 2.5 s, nothing slow.'],
  [
    'overview.speedFail',
    () => COPY.overview.speedFail(1, '12.4 s', '10 s', true),
    'Slow: 1 page or request over 10 s (worst 12.4 s). This fails the run.',
  ],
  [
    'overview.speedFail',
    () => COPY.overview.speedFail(3, '12.4 s', '4 s', true),
    'Slow: 3 pages or requests over 4 s (worst 12.4 s). This fails the run.',
  ],
  [
    'overview.speedFail',
    () => COPY.overview.speedFail(1, '12.4 s', undefined, true),
    'Slow: 1 page or request (worst 12.4 s). This fails the run.',
  ],
  [
    'overview.speedFail',
    () => COPY.overview.speedFail(2, '12.4 s', '10 s', false),
    'Slow: 2 pages or requests over 10 s (worst 12.4 s). This does not fail the run.',
  ],
  [
    'overview.pageLimit',
    () => COPY.overview.pageLimit(60, 14, 1000),
    'Page limit reached: checked 60 pages and found at least 14 more. Raise it with --max-pages <n> (up to 1000).',
  ],
  [
    'overview.safety',
    () => COPY.overview.safety(['/logout', '/settings/delete-account']),
    'Not requested, because a signed-in run never touches destructive addresses: /logout, /settings/delete-account.',
  ],
  [
    'overview.notChecked',
    () => COPY.overview.notChecked(2, 'route', '1 needs a sign-in, 1 did not load'),
    '2 routes could not be checked: 1 needs a sign-in, 1 did not load.',
  ],
  ['overview.notChecked', () => COPY.overview.notChecked(2, 'URL', '1 needs a sign-in'), '2 URLs could not be checked: 1 needs a sign-in.'],

  ['picture.showAt', () => COPY.picture.showAt(768), 'Show the picture at 768 px'],
  ['picture.edge', () => COPY.picture.edge(375), 'The dashed line is the right edge of the 375 px screen.'],
  ['picture.screen', () => COPY.picture.screen(1440), 'Screen width: 1440 px.'],
  ['picture.plain', () => COPY.picture.plain(375), 'Taken at 375 px. Nothing is marked on this picture.'],
  ['picture.plain', () => COPY.picture.plain(undefined), 'Nothing is marked on this picture.'],
  ['reviewPicture.part', () => COPY.reviewPicture.part(2), 'part 2 of the page'],
  ['findings.intro', () => COPY.findings.intro(29, 29), '29 findings. Each says what it is, where, why it matters and what to do.'],
  ['findings.intro', () => COPY.findings.intro(1, 1), '1 finding. Each says what it is, where, why it matters and what to do.'],
  ['findings.intro', () => COPY.findings.intro(20, 1), '20 findings, 1 fix. Each says what it is, where, why it matters and what to do.'],
  ['findings.intro', () => COPY.findings.intro(29, 12), '29 findings, 12 fixes. Each says what it is, where, why it matters and what to do.'],
  ['findings.ignoredToggle', () => COPY.findings.ignoredToggle(1), 'Show 1 ignored'],
  ['findings.alsoOn', () => COPY.findings.alsoOn(1), 'Also on 1 other page'],
  ['findings.alsoOn', () => COPY.findings.alsoOn(19), 'Also on 19 other pages'],
  ['findings.moreHere', () => COPY.findings.moreHere(1, true), 'and 1 more element on this page'],
  ['findings.moreHere', () => COPY.findings.moreHere(164, true), 'and 164 more elements on this page'],
  ['findings.moreHere', () => COPY.findings.moreHere(2, false), 'and 2 more on this page'],
  ['ignore.everywhereOf', () => COPY.ignore.everywhereOf(23), 'Everywhere (23 entries)'],
  ['findings.moreAlike', () => COPY.findings.moreAlike(1), 'and 1 more element like it'],
  ['findings.moreAlike', () => COPY.findings.moreAlike(8), 'and 8 more elements like it'],
  ['findings.ignoredFold', () => COPY.findings.ignoredFold(1), '1 finding ignored on purpose'],
  ['findings.ignoredFold', () => COPY.findings.ignoredFold(3), '3 findings ignored on purpose'],
  ['findings.widthsNamed', () => COPY.findings.widthsNamed(['phone', 'tablet']), 'on phone, tablet'],
  ['findings.widthsNamed', () => COPY.findings.widthsNamed(['desktop']), 'on desktop'],
  ['findings.widthsPx', () => COPY.findings.widthsPx(1440), 'at 1440 px'],
  ['findings.widthsPx', () => COPY.findings.widthsPx(375), 'at 375 px'],
  // the three widths of a default run get their names; any other run says the pixels; a finding at every width of a run with two or more says so
  ['widths', () => COPY.widths([375], [375, 768, 1440]), 'on phone'],
  ['widths', () => COPY.widths([375, 768], [375, 768, 1440]), 'on phone, tablet'],
  ['widths', () => COPY.widths([1440, 375], [375, 768, 1440]), 'on phone, desktop'],
  ['widths', () => COPY.widths([375, 768, 1440], [375, 768, 1440]), 'at every screen size'],
  ['widths', () => COPY.widths([375], [375, 1440]), 'at 375 px'],
  ['widths', () => COPY.widths([375, 1440], [320, 375, 768, 1440]), 'at 375, 1440 px'],
  ['widths', () => COPY.widths([320, 375, 768, 1440], [320, 375, 768, 1440]), 'at every screen size'],
  ['widths', () => COPY.widths([375, 768], [375, 768, 1440, 1920]), 'at 375, 768 px'],
  ['widths', () => COPY.widths([375], [375]), 'at 375 px'],
  ['widths', () => COPY.widths([], [375, 768, 1440]), ''],
  ['widths', () => COPY.widths([375], []), 'at 375 px'],
  // the names of the screens (D411): a table cell, the name of one width, and a screen with its size
  ['sizes.cell', () => COPY.sizes.cell([375], [375, 1728], [{ name: 'phone', width: 375, height: 812 }]), 'phone'],
  ['sizes.cell', () => COPY.sizes.cell([375, 1728], [375, 1728], []), 'every size'],
  ['sizes.name', () => String(COPY.sizes.name(1536, [{ name: 'windows-16', width: 1536, height: 960 }])), '16-inch Windows laptop'],
  ['sizes.withSize', () => COPY.sizes.withSize({ name: 'macbook-16', width: 1728, height: 1117 }), '16-inch MacBook Pro (1728 x 1117)'],
  [
    'compare.sizes.note',
    () => COPY.compare.sizes.note({ added: [{ width: 1728, name: '16-inch MacBook Pro' }], removed: [], resized: [] }),
    'The two runs used different screen sizes. New in this run: 16-inch MacBook Pro (1728 px). Only a problem at a size that both used can be called fixed.',
  ],
  ['compare.sizes.list', () => COPY.compare.sizes.list([{ width: 1440, name: null }, { width: 375, name: 'phone' }]), '1440 px, phone (375 px)'],
  ['compare.sizes.heights', () => COPY.compare.sizes.heights([{ width: 768, name: 'tablet', then: 900, now: 1024 }]), 'tablet (768 px) was 900 high in the earlier run and is 1024 high now'],
  ['findings.suppressed', () => COPY.findings.suppressed('accepted by the design team'), 'suppressed: accepted by the design team'],
  ['findings.urls', () => COPY.findings.urls(1), '1 URL'],
  ['findings.urls', () => COPY.findings.urls(8), '8 URLs'],
  ['findings.onUrls', () => COPY.findings.onUrls(8), 'on 8 URLs'],
  ['findings.onUrls', () => COPY.findings.onUrls(2), 'on 2 URLs'],
  ['findings.showUrls', () => COPY.findings.showUrls(1), 'Show the 1 URL'],
  ['findings.showUrls', () => COPY.findings.showUrls(40), 'Show the 40 URLs'],
  ['findings.urlsMore', () => COPY.findings.urlsMore(40), 'Showing 20 of 40 URLs (the report keeps 20).'],
  ['findings.urlsMore', () => COPY.findings.urlsMore(60), 'Showing 20 of 60 URLs (the report keeps 20).'],

  ['a11y.helpLink', () => COPY.a11y.helpLink('label'), 'Read the axe guide for label'],
  ['a11y.helpLink', () => COPY.a11y.helpLink('color-contrast'), 'Read the axe guide for color-contrast'],

  ['routes.checkedAll', () => COPY.routes.checkedAll(33), '33 routes checked'],
  ['routes.checkedAll', () => COPY.routes.checkedAll(1), '1 route checked'],
  ['routes.checkedNot', () => COPY.routes.checkedNot(33, 35), '33 of 35 routes checked; 2 could not be'],
  ['routes.checkedNot', () => COPY.routes.checkedNot(58, 60, 'URL'), '58 of 60 URLs checked; 2 could not be'],
  ['routes.clean', () => COPY.routes.clean(21), '21 routes with no Must fix or Should fix items'],
  ['routes.clean', () => COPY.routes.clean(1), '1 route with no Must fix or Should fix items'],
  ['routes.items', () => COPY.routes.items(1, 0, 0), '1 must fix'],
  ['routes.items', () => COPY.routes.items(0, 0, 1), '1 worth a look'],
  ['routes.items', () => COPY.routes.items(0, 0, 4), '4 worth a look'],
  ['routes.items', () => COPY.routes.items(2, 3, 4), '2 must fix, 3 should fix, 4 worth a look'],
  ['routes.items', () => COPY.routes.items(0, 0, 0), 'none'],
  // the strip of the Routes tab: all checked, or how many could not be (Fable F8)
  ['routes.checked', () => COPY.routes.checked({ routes: 35, notChecked: 2 }), '33 of 35 routes checked; 2 could not be'],
  ['routes.checked', () => COPY.routes.checked({ routes: 35, notChecked: 0 }), '35 routes checked'],
  ['routes.checked', () => COPY.routes.checked({ routes: 1, notChecked: 0 }), '1 route checked'],
  ['routes.checked', () => COPY.routes.checked({ routes: 2, notChecked: 5 }), '0 of 2 routes checked; 2 could not be'], // a count that does not fit the routes never goes below 0 checked
  ['routes.incomplete', () => COPY.routes.incomplete(['console', 'a11y']), 'incomplete: console, a11y'],
  // `links` is no check: a reader must not take it for broken-links
  ['routes.incomplete', () => COPY.routes.incomplete(['console', 'links']), 'incomplete: console, start page links not read'],
  ['routes.incomplete', () => COPY.routes.incomplete(['sign-in']), 'incomplete: links led to another site, sign-in may be lost'],
  ['routes.incomplete', () => COPY.routes.incomplete(['refused']), 'incomplete: the site refused the page'],
  ['verdict.incompleteRefused', () => COPY.verdict.incompleteRefused(1), 'The site refused 1 page check, which looks like protection against automated visits. What it refused was not checked.'],
  ['verdict.incompleteRefused', () => COPY.verdict.incompleteRefused(3), 'The site refused 3 page checks, which looks like protection against automated visits. What it refused was not checked.'],
  ['overview.refused', () => COPY.overview.refused(1), 'The site refused 1 page check, which looks like protection against automated visits. No check ran on what it refused.'],
  ['routes.tagCount', () => COPY.routes.tagCount(1), '1 route'],
  ['routes.tagCount', () => COPY.routes.tagCount(12), '12 routes'],
  ['routes.urlsShown', () => COPY.routes.urlsShown(20, 212), 'Showing the first 20 of 212 URLs.'],
  ['routes.widthMark', () => COPY.routes.widthMark(375, 'ok'), '375 px: no problem'],
  ['routes.widthMark', () => COPY.routes.widthMark(1440, 'problem'), '1440 px: a problem to fix'],
  ['routes.widthMark', () => COPY.routes.widthMark(320, 'unchecked'), '320 px: could not be checked'],
  ['routes.widthMark', () => COPY.routes.widthMark(768, 'skipped'), '768 px: skipped, the time ran out'],

  // the three numbers can be checked against Findings (Fable F28): a slow warning is a tip, so it has no count of its own
  ['performance.verdict', () => COPY.performance.verdict({ exceeded: 0, tips: 10, routes: 9 }), '0 limits exceeded, 10 tips, on 9 routes'],
  ['performance.verdict', () => COPY.performance.verdict({ exceeded: 1, tips: 9, routes: 9 }), '1 limit exceeded, 9 tips, on 9 routes'],
  ['performance.verdict', () => COPY.performance.verdict({ exceeded: 1, tips: 1, routes: 1 }), '1 limit exceeded, 1 tip, on 1 route'],
  ['performance.problemCaption', () => COPY.performance.problemCaption(3), '3 routes with a measure that is not good'],
  ['performance.problemCaption', () => COPY.performance.problemCaption(1, 'URL'), '1 URL with a measure that is not good'],
  ['performance.slowRequest', () => COPY.performance.slowRequest('GET /api/feed', '7 s', '5 s'), 'GET /api/feed took 7 s (over 5 s)'],
  [
    'hint.slow',
    () => COPY.hint.slow('5 s'),
    'Pages and requests that took longer than 5 s. A slow request sits under the page load it belongs to.',
  ], // FIXED
  [
    'hint.slow',
    () => COPY.hint.slow(undefined),
    'Pages and requests that took longer than the warn limit. A slow request sits under the page load it belongs to.',
  ],
  ['performance.limitLine', () => COPY.performance.limitLine('2.5 s', '4 s'), 'Good: 2.5 s or less. Poor: over 4 s.'],
  ['performance.limitLine', () => COPY.performance.limitLine('200 ms', '500 ms'), 'Good: 200 ms or less. Poor: over 500 ms.'],
  ['performance.cleanFold', () => COPY.performance.cleanFold(33), '33 routes with every measure good'],
  ['performance.cleanFold', () => COPY.performance.cleanFold(54, 'URL'), '54 URLs with every measure good'],
  ['performance.slowLoad', () => COPY.performance.slowLoad('12.4 s', '10 s'), 'Page took 12.4 s to load (over 10 s)'], // FIXED
  ['performance.slowLoad', () => COPY.performance.slowLoad('6.2 s', '5 s'), 'Page took 6.2 s to load (over 5 s)'], // FIXED
  [
    'performance.slowPending',
    () => COPY.performance.slowPending('GET /api/feed/stream-poll', '10 s'),
    'GET /api/feed/stream-poll did not finish within 10 s',
  ], // FIXED
  ['performance.slowPending', () => COPY.performance.slowPending('GET /api/feed', '4 s'), 'GET /api/feed did not finish within 4 s'],
  [
    'performance.verdictOk',
    () => COPY.performance.verdictOk('10 s'),
    'No page or request went over the fail limit of 10 s. Tips never fail the run.',
  ],
  ['performance.verdictOk', () => COPY.performance.verdictOk('4 s'), 'No page or request went over the fail limit of 4 s. Tips never fail the run.'],
  ['performance.verdictOk', () => COPY.performance.verdictOk(undefined), 'No page or request went over the fail limit. Tips never fail the run.'],
  ['performance.slowTwice', () => COPY.performance.slowTwice('10.7 s, then 2.0 s', undefined), 'Page took 10.7 s, then 2.0 s on a second load'],
  ['review.smallThings', () => COPY.review.smallThings(3), 'Small things (3)'],
  ['review.known', () => COPY.review.known(16), 'Reported by an earlier review, not checked again here (16)'],
  ['review.knownRun', () => COPY.review.knownRun('20261201-080000-aaaa'), 'run 20261201-080000-aaaa'],
  ['review.gone', () => COPY.review.gone(2), 'No longer there, says the reviewer (2)'],
  ['performance.slowTwice', () => COPY.performance.slowTwice('2.0 s on a second load', '10 s'), 'Page took 2.0 s on a second load (over 10 s)'],
  [
    'performance.slowIntro',
    () => COPY.performance.slowIntro('5 s', '10 s'),
    "Over 5 s warns. Over 10 s on your own site fails the run. Another company's server only warns, and a request that never finished only warns. A page over the fail limit is loaded a second time, and fails only when both loads are over it.",
  ],
  [
    'performance.slowIntro',
    () => COPY.performance.slowIntro('2 s', '4 s'),
    "Over 2 s warns. Over 4 s on your own site fails the run. Another company's server only warns, and a request that never finished only warns. A page over the fail limit is loaded a second time, and fails only when both loads are over it.",
  ],
  [
    'performance.slowIntro',
    () => COPY.performance.slowIntro(undefined, undefined),
    "Over the warn limit warns. Over the fail limit on your own site fails the run. Another company's server only warns, and a request that never finished only warns. A page over the fail limit is loaded a second time, and fails only when both loads are over it.",
  ],
  ['verdict.incompleteUnchecked', () => COPY.verdict.incompleteUnchecked(0, 1), '0 of 1 route checked; 1 could not be. Fix the cause and run again.'],
  ['verdict.incompleteUnchecked', () => COPY.verdict.incompleteUnchecked(38, 40), '38 of 40 routes checked; 2 could not be. Fix the cause and run again.'],
  ['verdict.incompleteThrew', () => COPY.verdict.incompleteThrew(1), 'A check did not complete on 1 page pass. Fix the cause and run again.'],
  ['verdict.incompleteThrew', () => COPY.verdict.incompleteThrew(3), 'A check did not complete on 3 page passes. Fix the cause and run again.'],
  ['verdict.incompleteNeedModel', () => COPY.verdict.incompleteNeedModel(1), '1 flow needs a model or a cached action, so the run is incomplete.'],
  ['verdict.incompleteNeedModel', () => COPY.verdict.incompleteNeedModel(2), '2 flows need a model or a cached action, so the run is incomplete.'],
  ['performance.slowNone', () => COPY.performance.slowNone('5 s'), 'No page or request took over 5 s.'], // FIXED by the spec
  ['performance.slowNone', () => COPY.performance.slowNone('2 s'), 'No page or request took over 2 s.'],
  ['performance.slowNone', () => COPY.performance.slowNone(undefined), 'No page or request went over the warn limit.'],

  [
    'performance.previousRun',
    () => COPY.performance.previousRun('pr-42/20261218-101500-a1b2', 'group', 'run'),
    'Compared with run pr-42/20261218-101500-a1b2, the previous run of this group',
  ],
  [
    'performance.previousRun',
    () => COPY.performance.previousRun('20261218-101500-a1b2', 'command-and-base-url', 'crawl'),
    'Compared with run 20261218-101500-a1b2, the previous crawl of this site',
  ],
  [
    'performance.previousSummary',
    () => COPY.performance.previousSummary({ compared: 42, worse: 3, newPages: 2, gonePages: 1 }),
    'Of 42 checks in both runs, 3 got slower or heavier than the limits. 2 checks are not in the earlier run. 1 is not in this run.',
  ],
  [
    'performance.previousSummary',
    () => COPY.performance.previousSummary({ compared: 3, worse: 0, newPages: 0, gonePages: 0 }),
    'Of 3 checks in both runs, no check got slower or heavier than the limits.',
  ],
  [
    'performance.previousSummary',
    () => COPY.performance.previousSummary({ compared: 1, worse: 1, newPages: 1, gonePages: 2 }),
    'Of 1 check in both runs, 1 got slower or heavier than the limits. 1 check is not in the earlier run. 2 are not in this run.',
  ],
  [
    'performance.previousSummary',
    () => COPY.performance.previousSummary({ compared: 0, worse: 0, newPages: 2, gonePages: 3 }),
    'No check is in both runs, so none could be compared. 2 checks are not in the earlier run. 3 are not in this run.',
  ],
  ['performance.previousMore', () => COPY.performance.previousMore(5), 'and 5 more that got slower or heavier than the limits'],
  ['performance.previousLcp', () => COPY.performance.previousLcp('2.1 s', '0.6 s'), 'LCP 2.1 s, up 0.6 s'],
  ['performance.previousTransfer', () => COPY.performance.previousTransfer('1.4 MB', '380 KB'), 'transfer 1.4 MB, up 380 KB'],

  ['network.slowApi', () => COPY.network.slowApi('2.5 s', '1 s'), 'took 2.5 s (the limit for a call is 1 s)'], // FIXED
  ['network.heavy', () => COPY.network.heavy('3.7 MB', '1000 KB'), '3.7 MB transferred (the limit is 1000 KB)'],
  ['network.heavy', () => COPY.network.heavy('3.1 MB', '3.0 MB'), '3.1 MB transferred (the limit is 3.0 MB)'],
  ['network.totals', () => COPY.network.totals(105, '3,707', '33.0 MB'), '105 checks made 3,707 requests and moved 33.0 MB.'],
  ['network.totals', () => COPY.network.totals(1, '38', '0.5 MB'), '1 check made 38 requests and moved 0.5 MB.'],
  ['network.totals', () => COPY.network.totals(1, '1', '4 KB'), '1 check made 1 request and moved 4 KB.'],
  ['network.totalsNoSize', () => COPY.network.totalsNoSize(3, '120'), '3 checks made 120 requests.'],
  ['network.totalsNoSize', () => COPY.network.totalsNoSize(1, '1'), '1 check made 1 request.'],
  // the three limits are the run's own, so each is a parameter: the same sentence as the fixed one of copy.md for the defaults
  ['network.limits', () => COPY.network.limits('1 s', '5 s', '10 s'), 'Limits used: a call over 1 s is a tip; a request over 5 s warns and over 10 s fails the run.'],
  ['network.limits', () => COPY.network.limits('1.2 s', '3 s', '8 s'), 'Limits used: a call over 1.2 s is a tip; a request over 3 s warns and over 8 s fails the run.'],
  ['network.failedNone', () => COPY.network.failedNone(1), '1 call failed'],
  ['network.failedNone', () => COPY.network.failedNone(5), '5 calls failed'],
  ['network.showFailed', () => COPY.network.showFailed(1), 'Show the failed request'],
  ['network.showFailed', () => COPY.network.showFailed(4), 'Show the 4 failed requests'],
  ['network.showSomeFailed', () => COPY.network.showSomeFailed(25, 1200), 'Show 25 of the 1,200 failed requests'],
  ['network.failedLabel', () => COPY.network.failedLabel('/a', 375), 'Failed requests of /a at 375 px'],
  ['network.moreInFile', () => COPY.network.moreInFile(15), 'and 15 more in the file'],
  ['network.moreInFiles', () => COPY.network.moreInFiles(1500), 'and 1,500 more in the request files'],
  ['network.cancelledLine', () => COPY.network.cancelledLine(1), '1 request was cancelled by the browser. This is not a failure.'],
  ['network.cancelledLine', () => COPY.network.cancelledLine(1200), '1,200 requests were cancelled by the browser. This is not a failure.'],
  ['network.notAnalyzed', () => COPY.network.notAnalyzed(1440, 'request log not found'), 'at 1440 px: request log not found'],

  ['review.ran', () => COPY.review.ran(3), 'An AI reviewed the pages and made 3 suggestions. They are advice and never fail the run.'],
  ['review.ran', () => COPY.review.ran(1), 'An AI reviewed the pages and made 1 suggestion. They are advice and never fail the run.'],
  ['review.judgeOnly', () => COPY.review.judgeOnly('declined'), 'The spec rules were judged by an AI, but the pages were not reviewed (declined).'],
  // a reason it was not told is not named, and with no reason nothing is claimed
  ['review.judgeOnly', () => COPY.review.judgeOnly('unattended'), 'The spec rules were judged by an AI, but the pages were not reviewed.'],
  ['review.judgeOnly', () => COPY.review.judgeOnly(), 'The spec rules were judged by an AI, but the pages were not reviewed.'],
  ['review.model', () => COPY.review.model('claude-haiku-5-5'), 'Reviewer: claude-haiku-5-5'],
  ['review.offered', () => COPY.review.offered(1, 5, [375, 1440]), 'Offered: 1 route (5 URLs) at 375, 1440 px'],
  ['review.offered', () => COPY.review.offered(25, 25, [375, 768, 1440]), 'Offered: 25 routes at 375, 768, 1440 px'],
  ['review.reviewedCount', () => COPY.review.reviewedCount(1, 4), 'Reviewed (reported by the reviewer): 1 route (4 URLs)'],
  ['review.reviewedCount', () => COPY.review.reviewedCount(23, 23), 'Reviewed (reported by the reviewer): 23 routes'],
  [
    'review.notReported',
    () => COPY.review.notReported(['/perf/ok', '/perf/oversized-image']),
    'Offered but not reported as reviewed: 2 routes (/perf/ok, /perf/oversized-image)',
  ],
  [
    'review.leftOut',
    () =>
      COPY.review.leftOut([
        '/perf/render-blocking', '/perf/slow-api', '/perf/uncompressed-text', '/perf/unused-js',
        '/security', '/security/missing-headers', '/security/ok', '/security/server-disclosure',
      ]),
    'Left out of the pack: 8 routes (/perf/render-blocking, /perf/slow-api, /perf/uncompressed-text, /perf/unused-js, /security, /security/missing-headers, /security/ok, /security/server-disclosure)',
  ],
  // the routes the report names, and the ones it only counts (it keeps at most 200 names)
  ['review.leftOut', () => COPY.review.leftOut(['/a', '/b'], 3), 'Left out of the pack: 5 routes (/a, /b, and 3 more)'],
  ['review.leftOut', () => COPY.review.leftOut([], 2), 'Left out of the pack: 2 routes (and 2 more)'],
  ['review.routes', () => COPY.review.routes(1, 1), '1 route'],
  ['review.routes', () => COPY.review.routes(23, 60), '23 routes (60 URLs)'],
  ['review.atWidths', () => COPY.review.atWidths([375, 1440]), 'at 375, 1440 px'],
  ['review.notReviewable', () => COPY.review.notReviewable(['/members', '/slow']), 'Could not be reviewed: 2 routes (/members, /slow)'],
  ['review.notReviewable', () => COPY.review.notReviewable(['/members']), 'Could not be reviewed: 1 route (/members)'],

  ['anomalies.passes', () => COPY.anomalies.passes(6), 'Read the numbers of 6 page visits.'],
  ['anomalies.passes', () => COPY.anomalies.passes(1), 'Read the numbers of 1 page visit.'],
  ['anomalies.widths', () => COPY.anomalies.widths([375]), '375 px'],
  ['anomalies.widths', () => COPY.anomalies.widths([375, 768, 1440]), '375, 768 and 1440 px'],
  ['anomalies.atWidths', () => COPY.anomalies.atWidths([375, 768]), 'At 375 and 768 px: '],
  ['anomalies.compared', () => COPY.anomalies.compared('pr-42/r1'), 'Compared with the earlier run pr-42/r1.'],
  ['anomalies.notCompared', () => COPY.anomalies.notCompared('there is none'), 'Not compared with an earlier run: there is none.'],
  ['anomalies.earlierRun', () => COPY.anomalies.earlierRun('pr-42/r1'), 'the earlier run pr-42/r1'],
  ['anomalies.firstOf', () => COPY.anomalies.firstOf(100, 250), 'The table covers the first 100 of 250 flagged numbers. To see them all, run smokejumper analyze --print on this run.'],

  ['ai.notRun', () => COPY.ai.notRun('unattended'), 'not run (no one to approve sending pages)'], // FIXED
  ['ai.notRun', () => COPY.ai.notRun('declined'), 'not run (declined)'], // FIXED
  ['ai.lineRan', () => COPY.ai.lineRan(1, 1, 3), '1 of 1 route reviewed, 3 suggestions'],
  ['ai.lineRan', () => COPY.ai.lineRan(23, 25, 1), '23 of 25 routes reviewed, 1 suggestion'],
  ['ai.lineRanPack', () => COPY.ai.lineRanPack(25, 3), '25 routes in the pack, 3 suggestions'],
  ['ai.lineRanPack', () => COPY.ai.lineRanPack(1, 1), '1 route in the pack, 1 suggestion'],
  ['ai.lineRanEmpty', () => COPY.ai.lineRanEmpty(23, 25), '23 of 25 routes reviewed, nothing to suggest'],
  ['ai.lineRanEmptyPack', () => COPY.ai.lineRanEmptyPack(25), '25 routes in the pack, nothing to suggest'],
  ['ai.lineNoCoverage', () => COPY.ai.lineNoCoverage(3), '3 suggestions; routes covered: not recorded'],
  ['ai.lineNoCoverage', () => COPY.ai.lineNoCoverage(0), 'nothing to suggest; routes covered: not recorded'],

  ['analysis.flagged', () => COPY.analysis.flagged(30), 'code flagged 30 things to look at; the AI was not asked'], // FIXED
  ['analysis.flagged', () => COPY.analysis.flagged(100, true), 'code flagged at least 100 things to look at; the AI was not asked'],
  ['analysis.flagged', () => COPY.analysis.flagged(1), 'code flagged 1 thing to look at; the AI was not asked'],
  ['analysis.flagged', () => COPY.analysis.flagged(0), 'code flagged 0 things to look at; the AI was not asked'],
  ['analysis.analysed', () => COPY.analysis.analysed(0), 'an AI looked at the flagged numbers and found 0 odd things'],
  ['analysis.analysed', () => COPY.analysis.analysed(2), 'an AI looked at the flagged numbers and found 2 odd things'],
  ['analysis.analysed', () => COPY.analysis.analysed(1), 'an AI looked at the flagged numbers and found 1 odd thing'],

  // the spec fields (D336): "changed", never "reviewed"
  [
    'specs.refresh',
    () => COPY.specs.refresh({ total: 12, fresh: 9, stale: 2, never: 1 }),
    '12 specs: 9 last changed by an AI refresh in the 90 days before this run, 2 longer ago, 1 never.',
  ],
  [
    'specs.refresh',
    () => COPY.specs.refresh({ total: 1, fresh: 0, stale: 0, never: 1 }),
    '1 spec: 0 last changed by an AI refresh in the 90 days before this run, 0 longer ago, 1 never.',
  ],
  ['specs.reviewedOn', () => COPY.specs.reviewedOn('2026-12-01', 'claude-code'), 'last changed by an AI refresh on 2026-12-01 (claude-code)'],
  ['specs.reviewedOn', () => COPY.specs.reviewedOn('2026-12-01', undefined), 'last changed by an AI refresh on 2026-12-01'],
  ['specs.reviewedLongAgo', () => COPY.specs.reviewedLongAgo('2026-06-01', 201), 'last changed by an AI refresh on 2026-06-01, 201 days before this run'],
  ['specs.reviewedLongAgo', () => COPY.specs.reviewedLongAgo('2026-09-18', 1), 'last changed by an AI refresh on 2026-09-18, 1 day before this run'],

  // the run's provenance (p6); the sentences are p6's, word for word
  ['run.crawlAuth', () => COPY.run.crawlAuth('user'), 'crawled signed in as "user"'], // FIXED
  ['run.commit', () => COPY.run.commit('a1b2c3d', 'main'), 'commit a1b2c3d on main'],
  ['run.commit', () => COPY.run.commit('a1b2c3d', null), 'commit a1b2c3d (detached)'],
  ['run.dirty', () => COPY.run.dirty(3), 'dirty: 3 files were not committed when this run was made'],
  ['run.dirty', () => COPY.run.dirty(1), 'dirty: 1 file was not committed when this run was made'],
  ['run.dirty', () => COPY.run.dirty(null), 'dirty: files were not committed when this run was made'],
  ['run.notCompared', () => COPY.run.notCompared(1), '1 git-lfs file was not compared'],
  ['run.notCompared', () => COPY.run.notCompared(3), '3 git-lfs files were not compared'],
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown('timeout'), 'uncommitted changes were not checked: git did not answer in time'],
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown('error'), 'uncommitted changes were not checked: git could not be read'],
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown('index-flags'), 'uncommitted changes were not checked: a file is marked so that git does not report edits to it'],
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown('filters'), 'uncommitted changes were not checked: the changed files use git-lfs, which is not compared'],
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown('not-a-repo'), 'uncommitted changes were not checked'], // a reason p6 never writes beside dirty: null
  ['run.dirtyUnknown', () => COPY.run.dirtyUnknown(undefined), 'uncommitted changes were not checked'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('not-a-repo'), 'not a git repository'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('no-git'), 'git was not found'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('no-commit'), 'the repository has no commit yet'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('timeout'), 'git did not answer in time'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('error'), 'git could not be read'],
  // p6 writes these two beside `dirty: null`, never with `git: null`; the sentences exist so that the table has a row for every reason
  ['run.gitUnknown', () => COPY.run.gitUnknown('index-flags'), 'git does not report edits to some files'],
  ['run.gitUnknown', () => COPY.run.gitUnknown('filters'), 'git-lfs files cannot be compared'],
  ['run.gitUnknown', () => COPY.run.gitUnknown(undefined), 'git could not be read'],
  ['run.app', () => COPY.run.app('1.4.2', 'package.json'), 'app version 1.4.2 (from package.json)'],
  ['run.app', () => COPY.run.app('1.4.2', 'config'), 'app version 1.4.2 (from the config)'],
  ['run.app', () => COPY.run.app('3.1.0', 'meta'), 'app version 3.1.0 (from a meta tag of the page)'],
  ['run.app', () => COPY.run.app('2.14.0', 'ai'), 'app version 2.14.0 (read from the page by the AI review, not verified)'],
  ['run.tool', () => COPY.run.tool('0.3.0'), 'smokejumper 0.3.0'],

  // the facts and the expander of "How this run was set up" (v0.4)
  ['setup.changed', () => COPY.setup.changed(3), '3 settings'],
  ['setup.changed', () => COPY.setup.changed(1), '1 setting'],
  ['setup.changed', () => COPY.setup.changed(0), 'none'],
  ['setup.uncommitted', () => COPY.setup.uncommitted(2), '2 files not committed'],
  ['setup.uncommitted', () => COPY.setup.uncommitted(1), '1 file not committed'],
  ['setup.uncommitted', () => COPY.setup.uncommitted(null), 'files not committed'],
  ['setup.widthsOnly', () => COPY.setup.widthsOnly([375, 1440]), '375, 1440 px'],
  ['setup.excluded', () => COPY.setup.excluded(2, 5), '2 patterns, 5 paths'],
  ['setup.excluded', () => COPY.setup.excluded(1, 0), '1 pattern'],
  ['setup.excludedByQuery', () => COPY.setup.excludedByQuery(3), '3 links left out by their query (crawl.excludeQuery)'],
  ['setup.excludedByQuery', () => COPY.setup.excludedByQuery(1), '1 link left out by their query (crawl.excludeQuery)'],
  ['setup.ignored', () => COPY.setup.ignored(2), '2 findings: show them'],
  ['setup.ignored', () => COPY.setup.ignored(1), '1 finding: show it'],
  ['setup.allSummary', () => COPY.setup.allSummary(37), 'Show all 37 settings, the flags, variables and uncommitted files'],
  ['setup.allSummary', () => COPY.setup.allSummary(1), 'Show the 1 setting, the flags, variables and uncommitted files'],
  ['setup.allSummary', () => COPY.setup.allSummary(0), 'Show the rest of the setup'],
  ['setup.atDefaultNotPrinted', () => COPY.setup.atDefaultNotPrinted(8), '8 more at their default are not printed.'],
  ['setup.atDefaultNotPrinted', () => COPY.setup.atDefaultNotPrinted(1), '1 more at its default is not printed.'],

  // the open fold
  ['setup.more', () => COPY.setup.more(412), 'and 412 more, not listed'],
  ['setup.more', () => COPY.setup.more(1), 'and 1 more, not listed'],
  ['setup.noneListed', () => COPY.setup.noneListed(25), '25 files, none listed by name'],
  ['setup.noneListed', () => COPY.setup.noneListed(1), '1 file, not listed by name'],
  ...COMPARE_CALLS,
];

/** Every path of COPY that holds a string or a function. */
function leafPaths(node: unknown, prefix: string, into: { strings: string[]; functions: string[] }): void {
  if (typeof node === 'string') into.strings.push(prefix);
  else if (typeof node === 'function') into.functions.push(prefix);
  else if (node !== null && typeof node === 'object') {
    for (const [key, child] of Object.entries(node)) leafPaths(child, prefix === '' ? key : `${prefix}.${key}`, into);
  }
}

describe('COPY: every string is the sentence of copy.md', () => {
  it.each(Object.entries(STRINGS))('%s', (path, expected) => {
    let node: unknown = COPY;
    for (const key of path.split('.')) node = (node as Record<string, unknown>)[key];
    expect(node).toBe(expected);
  });
});

describe('COPY: every function gives the sentence of copy.md', () => {
  it.each(CALLS.map(([path, actual, expected]) => [`${path} -> ${expected}`, actual, expected] as const))('%s', (_label, actual, expected) => {
    expect(actual()).toBe(expected);
  });
});

describe('COPY: no sentence is left without a row', () => {
  it('has a row for every string and for every function, and no row for a sentence that is gone', () => {
    const found = { strings: [] as string[], functions: [] as string[] };
    leafPaths(COPY, '', found);
    expect([...found.strings].sort()).toEqual(Object.keys(STRINGS).sort());
    expect([...found.functions].sort()).toEqual([...new Set(CALLS.map(([path]) => path))].sort());
  });
});

describe('COPY.run: the provenance of the run (p6)', () => {
  it('every reason and every source has a sentence of its own', () => {
    expect(new Set(GIT_REASONS.map((r) => COPY.run.gitUnknown(r))).size).toBe(GIT_REASONS.length);
    expect(new Set(APP_VERSION_SOURCES.map((s) => COPY.run.app('1.0.0', s))).size).toBe(APP_VERSION_SOURCES.length);
  });

  it('no provenance sentence prints a placeholder word for a missing value', () => {
    const sentences = [COPY.run.dirty(null), COPY.run.dirtyUnknown(undefined), COPY.run.gitUnknown(undefined), COPY.run.commit('a1b2c3d', null)];
    for (const s of sentences) expect(s).not.toMatch(/undefined|null|NaN/);
  });
});

describe('COPY: the words of the levels and the categories', () => {
  it('has a level word for every level and nothing else', () => {
    expect(Object.keys(COPY.level)).toEqual([...LEVELS]);
  });
  it('has a category word for every category and nothing else', () => {
    expect(Object.keys(COPY.category)).toEqual([...CATEGORIES]);
  });
});

/** Section 3 of copy.md: one row per source and per rule. */
const RULE_ROWS: ReadonlyArray<readonly [source: Parameters<typeof titleOf>[0], rule: string | undefined, title: string, todo: string]> = [
  ['overflow', undefined, 'Content does not fit the screen', 'Make the content fit the screen width. Let a wide table scroll inside its own box and give long text or images a maximum width.'],
  ['duplicate-requests', undefined, 'The same request is sent twice', 'Find the code that sends this request twice (often two components, or an effect that runs again) and send it once.'],
  ['console', undefined, 'An error shows in the browser console', 'Open the page, read the error and its line in the console, and fix the code that throws it.'],
  ['failed-requests', undefined, 'A request failed', 'Fix the address, the server error or the missing file that caused it, or allow the failure in the spec if it is expected.'],
  ['a11y', undefined, 'Accessibility problem', 'Change the element or attribute that the rule names until the rule passes. The how-to-fix link shows how.'],
  ['broken-links', undefined, 'A link leads nowhere', 'Fix the link address or add the missing page.'],
  ['perf', undefined, 'Speed tip', 'Read the tip and decide whether the page needs the change. A tip does not fail the run.'],
  ['vitals', undefined, 'A speed measure is over its limit', 'Open the Performance tab for the value and its limit, then fix the largest cause on that route.'],
  ['security', undefined, 'Security tip', 'Read the finding, then fix it on the server or in the page. A leaked secret also needs a new key.'],
  ['flow', undefined, 'A user journey broke', 'Repeat the journey by hand at the step that failed, then fix the page or update the step in the spec.'],
  ['page', undefined, 'The page could not be checked', 'Fix what blocks the page (sign-in, address, server) and run again. Nothing was checked on it.'],
  ['page', 'unreachable', 'The page did not load', 'Open the address in a browser. Start the server or fix the address, then run again.'],
  ['page', 'redirected-offsite', 'The page sent the run to another site', 'If the move is intended, set the spec to the new address. If not, fix the redirect.'],
  ['page', 'redirected-to-login', 'The page needs a sign-in the run does not have', 'Give the run a saved sign-in (smokejumper auth), or refresh the saved one if it expired.'],
  ['page', 'redirected-elsewhere', 'The page sent the run to another page', 'If the move is intended, update the route in the spec. If not, fix the redirect.'],
  ['security', 'secret-in-url', 'A secret is in a web address', 'Send it in a header or the request body instead, and replace the secret.'],
  ['security', 'secret-in-page', 'A secret is in the page', 'Remove it from the page source and replace the secret. Keep keys on the server.'],
  ['security', 'secret-in-page:google-api-key', 'Check that this Google API key is restricted', 'A browser key is meant to be visible. In the Google Cloud console, limit it to your site and to the APIs it needs.'],
  ['security', 'mixed-content', 'A secure page loads something over http', 'Change the address of the file to https.'],
  ['security', 'cookie-flags', 'A cookie is missing safety flags', 'Set HttpOnly, Secure and SameSite on the cookie.'],
  ['security', 'missing-headers', 'A safety header is missing', 'Add the header named in the finding in your server or hosting settings.'],
  ['security', 'open-cors', "Any site may read this page's data", 'Allow only your own origins, and never together with credentials.'],
  ['security', 'server-disclosure', 'The server names its software', 'Remove the version from the X-Powered-By or Server header.'],
  ['perf', 'oversized-image', 'An image is bigger than it needs to be', 'Resize the image to the size it is shown at, or serve a smaller copy for small screens.'],
  ['perf', 'uncompressed-text', 'Text is sent without compression', 'Turn on gzip or brotli for text responses on the server.'],
  ['perf', 'no-cache-static', 'A static file is not cached', 'Send a long Cache-Control on files whose name changes with their content.'],
  ['perf', 'large-js', 'A script file is large', 'Split the script, load it only where it is used, or drop what you do not need.'],
  ['perf', 'heavy-page', 'The page is heavy', 'Remove or shrink the largest files, and load the rest later.'],
  ['perf', 'slow-api', 'A call is slow', 'Look at what the call does on the server; add an index, cache the result, or return less.'],
  ['perf', 'render-blocking', 'A file holds up the first paint', 'Load it later (defer a script, inline the key CSS) so the page can draw first.'],
  ['perf', 'lazy-offscreen', 'An image far down the page loads at once', 'Add loading="lazy" so it loads when the visitor scrolls near it.'],
  ['perf', 'unused-js', 'Most of a script is never used', 'Split the script by page or remove the unused library.'],
  ['perf', 'budget-lcp', 'The main content shows later than your budget', 'Make the largest element load first: a smaller image, a faster server reply.'],
  ['perf', 'budget-cls', 'The layout jumps more than your budget', 'Give images, ads and embeds a fixed size so nothing moves when they load.'],
  ['perf', 'budget-transfer', 'The page moves more data than your budget', 'Remove or shrink the largest files on the route.'],
  ['perf', 'budget-requests', 'The page makes more requests than your budget', 'Combine, remove or defer requests you do not need.'],
  ['perf', 'slow-load', 'The page takes a long time to load', 'Find the slowest file or call in the request list and fix or defer it.'],
  ['perf', 'slow-request', 'A request takes a long time', 'Find out why this call is slow, or add its path to perf.longRequests if it is meant to stay open.'],
];

describe('titleOf and whatToDo', () => {
  it.each(RULE_ROWS)('%s %s has the title and sentence of copy.md', (source, rule, title, todo) => {
    expect(titleOf(source, rule)).toBe(title);
    expect(whatToDo(source, rule)).toBe(todo);
  });

  // D446: the axe rules with a title in plain words; the sentence of each is in a11y-todo.test.ts
  it.each<[string, string]>([
    ['color-contrast', 'Text is hard to read against its background'],
    ['image-alt', 'A picture has no text for screen readers'],
    ['link-name', 'A link has no name a screen reader can say'],
    ['button-name', 'A button has no name a screen reader can say'],
    ['label', 'A form field has no label'],
    ['select-name', 'A drop-down list has no name'],
    ['html-has-lang', 'The page does not say what language it is in'],
    ['document-title', 'The page has no title'],
    ['page-has-heading-one', 'The page has no main heading'],
    ['heading-order', 'The headings skip a level'],
    ['landmark-one-main', 'The page does not mark its main content'],
    ['landmark-unique', 'Two parts of the page have the same name'],
    ['region', "Some content is outside the page's marked parts"],
    ['meta-viewport', 'The page stops people from zooming in'],
    ['target-size', 'A tap target is too small'],
    ['link-in-text-block', 'A link looks like the text around it'],
    ['list', 'A list holds something that is not a list item'],
    ['listitem', 'A list item is outside a list'],
    ['frame-title', 'An embedded frame has no name'],
    ['nested-interactive', 'A control sits inside another control'],
    ['scrollable-region-focusable', 'A scrolling box cannot be reached with the keyboard'],
    ['aria-hidden-focus', 'The keyboard reaches something hidden from screen readers'],
    ['aria-allowed-attr', 'An element has an ARIA setting it cannot use'],
    ['aria-required-attr', 'An element lacks an ARIA setting it needs'],
    ['aria-valid-attr-value', 'An ARIA setting has a value that does not work'],
    ['aria-required-parent', 'An element is outside the ARIA parent it needs'],
    ['aria-required-children', 'An ARIA widget lacks the elements it needs inside'],
  ])('a11y %s has its title', (rule, title) => {
    expect(titleOf('a11y', rule)).toBe(title);
  });

  it('an unknown rule gets the sentence of its source', () => {
    expect(whatToDo('perf', 'no-such-rule')).toBe(whatToDo('perf'));
    expect(titleOf('perf', 'no-such-rule')).toBe(titleOf('perf'));
  });

  it('a rule of another source gets the sentence of its own source, not that rule', () => {
    expect(whatToDo('console', 'slow-api')).toBe(whatToDo('console'));
  });

  it('a name that Object.prototype holds is not a rule', () => {
    expect(whatToDo('perf', 'constructor')).toBe(whatToDo('perf'));
    expect(titleOf('perf', '__proto__')).toBe(titleOf('perf'));
  });
});
