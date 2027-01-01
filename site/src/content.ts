/**
 * Every word on the site lives in this file. Facts come from README.md, PRODUCT.md,
 * docs/cli.md, docs/analyze.md, docs/review.md, the 0.4.0 and 0.6.0 changesets and the 0.3 and 0.4 specs;
 * nothing here is invented. Where a line is an illustration (a sample finding, a sample spec, a
 * chart), the page labels it so. Node loads this file as it is (scripts/check-commands.mjs and
 * check-build.mjs import it), so it has no value import of another file of src/.
 */

export type Head = { a: string; em?: string; b?: string };

export const site = {
  name: 'smokejumper',
  version: '0.10.0',
  repo: 'https://github.com/abhijitbansal/smokejumper',
  npm: 'https://www.npmjs.com/package/smokejumper',
  license: 'Apache-2.0',
  /** On what came with 0.4.0 (compare and history). It stays "0.4.0" at a later release. */
  badge: 'New in 0.4.0',
  /** On what came with 0.3.0. It stays "0.3.0" at a later release. */
  badgeBefore: 'New in 0.3.0',
} as const;

export const nav = {
  links: [
    { label: 'The gate', href: '#gate' },
    { label: 'AI review', href: '#review' },
    { label: 'Report', href: '#report' },
    { label: 'Specs', href: '#specs' },
    { label: 'Safety', href: '#safety' },
    { label: 'CLI', href: '#cli' },
    { label: 'Compare', href: '#compare' },
    { label: 'Tested', href: '#tested' },
  ],
  cta: { label: 'Install', href: '#install' },
  github: 'GitHub',
  npm: 'npm',
  skip: 'Skip to content',
  /** The button that opens the section links under 76 rem, where the bar has no room for them. */
  menu: 'Sections',
} as const;

/** The link to the How it works page, in the top bar of every page (its words: how-content.ts). */
export const howNav = { label: 'How it works', href: './how.html' } as const;
/** The link to the CI page, in the top bar of every page (its words: ci-content.ts). */
export const ciNav = { label: 'CI', href: './ci.html' } as const;
/** The config section of the How it works page: listed in the section menu of every page. */
export const configNav = { label: 'The config', href: `${howNav.href}#config` } as const;

/* ---------------------------------------------------------------- hero and the drop */

export const hero = {
  kicker: 'smokejumper 0.10.0',
  title: { a: 'The QA pass your coding agent ', em: 'skips', b: '.' } satisfies Head,
  sub: 'It opens every page of your web app in a real browser at phone, tablet and 16-inch laptop sizes, and fails the build on what is broken. Code decides pass or fail.',
  primary: { label: 'Install', href: '#install' },
  secondary: { label: 'See what it checks', href: '#gate' },
  tagline: 'A QA agent for web apps. A CLI and a Claude Code skill.',
} as const;

/** The captions of the pinned drop, in the order the scroll reaches them. */
export const drop = {
  ariaLabel: 'A thermal map of an app, seen from above. The camera falls onto one page and finds a bug.',
  stillAlt:
    'A thermal map of pages laid out as a field of phone, tablet and desktop plates, with a few hot spots where bugs sit.',
  beats: [
    {
      id: 'crawl',
      kicker: 'Crawl or run specs',
      title: { a: 'Every page. ', em: 'Four', b: ' screens.' } satisfies Head,
      body: 'Give it a URL and crawl follows your links, no specs needed. Or run the specs you wrote. Each page loads at 375, 768, 1536 and 1728 px wide.',
    },
    {
      id: 'gate',
      kicker: 'The gate',
      title: { a: 'Code ', em: 'decides', b: '.' } satisfies Head,
      body: 'Nine checks run as plain code. The verdict has no model in it and needs no API key.',
    },
    {
      id: 'found',
      kicker: 'Exit code 1',
      title: { a: 'Cut off at ', em: '375', b: ' px.' } satisfies Head,
      body: 'overflow: content cut off or scrolling sideways at one of the widths. It fails the build.',
    },
  ],
  hud: {
    widths: ['375', '768', '1536', '1728'],
    widthsLabel: 'widths, px',
    modelLabel: 'model calls in the verdict',
    modelValue: '0',
    exitLabel: 'exit code',
    sample: 'Illustration: the plates stand for pages, the hot spots for findings.',
  },
} as const;

/* ---------------------------------------------------------------- the gate */

export const gate = {
  id: 'gate',
  kicker: 'The deterministic core',
  title: { a: 'No model in the ', em: 'verdict', b: '.' } satisfies Head,
  body: 'smokejumper uses a model only for cache misses and advisory judgments, and never to decide pass or fail. These nine code checks look at every page; four more, below, only advise.',
  columns: { check: 'Check', finds: 'What it finds', gates: 'Fails the build' },
  checks: [
    { id: 'overflow', finds: 'Content cut off or scrolling sideways at one of the widths', gates: 'yes', kind: 'gate' },
    { id: 'console', finds: 'Uncaught exceptions, unhandled rejections, console.error', gates: 'yes', kind: 'gate' },
    { id: 'failed-requests', finds: 'Requests to your own origin that fail, answer 4xx or 5xx, or are blocked by CORS', gates: 'yes', kind: 'gate' },
    { id: 'broken-links', finds: 'Links of your own site that answer 400 or more, except 401', gates: 'yes', kind: 'gate' },
    { id: 'a11y', finds: 'axe-core violations (WCAG 2.2 AA)', gates: 'only if you turn it on (`checks.a11y.gate`)', kind: 'advisory' },
    { id: 'duplicate-requests', finds: 'The same API call sent twice within a second', gates: 'yes, except with --dev-server', kind: 'gate' },
    { id: 'perf', finds: 'Nine audits and two time rules (heavy pages, large scripts, slow calls) and your own budgets', gates: 'a page load over 10 s twice, or a request over 10 s; budgets, if you opt in', kind: 'gate' },
    { id: 'security', finds: 'Secrets in URLs and pages, weak cookies, missing headers, open CORS', gates: 'never (advisory)', kind: 'advisory' },
    { id: 'layout', finds: 'A box that stays on screen over text or a button, and content that runs into the next block', gates: 'never (advisory)', kind: 'advisory' },
  ],
  counter: { value: '0', label: 'model calls in the verdict' },
  modes: [
    {
      title: 'Crawl',
      body: 'No specs to start. It follows your links and checks every page. A link that acts, such as add-to-cart, is left alone.',
      command: 'npx smokejumper crawl http://localhost:3000 --dev-server',
    },
    {
      title: 'Run specs',
      body: 'Short per-route intents in smokejumper/specs/, one file per route or many in one.',
      command: 'npx smokejumper run',
    },
    {
      title: 'Only what changed',
      body: 'It maps a git diff to the pages it touches and runs only those.',
      command: 'npx smokejumper run --changed --base origin/main',
    },
    {
      title: 'On every pull request',
      body: 'New in 0.7: one command writes the GitHub workflow. The result comes as one comment, and AI is off unless you turn it on.',
      command: 'npx smokejumper init --ci',
    },
  ],
  facts: [
    { title: 'Made for agents', body: 'A bundled skill lets Claude Code or Codex run it (Cursor is unconfirmed), read report.json, fix and rerun. Nothing prompts.' },
    { title: 'Evidence, redacted', body: 'report.html links each finding to its screenshot, trace and requests. Known secret shapes are masked.' },
    { title: 'Works behind a login', body: 'auth from-chrome copies the sign-in of your running Chrome; auth login opens a window instead.' },
    { title: 'Four more that advise', body: 'New in 0.7: content (text such as undefined), page-basics (a missing title or description), outside-links (dead links to other sites) and keyboard. Any check can be switched off.' },
    { title: 'Redirects you expect', body: 'New in 0.7: redirectsTo in a spec says where a page should send a visitor. A page that lands elsewhere fails.' },
    { title: 'Light and dark', body: 'New in 0.7: colorSchemes: [light, dark] in the config checks dark mode too, at the smallest and the largest screen.' },
  ],
} as const;

/* ---------------------------------------------------------------- AI review */

export const review = {
  id: 'review',
  kicker: 'AI review',
  badge: 'Partly new in 0.3.0',
  title: { a: 'A manual tester\u2019s ', em: 'eye', b: ' after every run.' } satisfies Head,
  body: 'Code checks catch what a rule can describe. For wording, a layout that looks wrong or a confusing page, your coding agent\u2019s own model reviews the screenshots. Since 0.3 the skill does it after every QA run, and it asks first for a site that is not public or a run that signs in.',
  steps: [
    {
      title: 'The run ends',
      body: 'The code checks have already decided pass or fail. Nothing below can change that verdict.',
      aside: 'Findings of a review never gate.',
    },
    {
      title: 'One question',
      body: 'Send these pages to your coding agent\u2019s model? The yes must come from you. No answer is a no.',
      aside: 'With nobody to ask, in CI or an unattended agent, it never runs, and the report says so.',
    },
    {
      title: 'Pictures first, then the words',
      body: 'Helper agents read the pages, pictures first. Your agent joins what they found, puts small faults on one line and says how to fix the rest.',
      aside: 'The report names every route left out. Your own wishes, in plain words (review.instructions), are judged too.',
    },
  ],
  question: {
    ask: 'Send these pages to your coding agent\u2019s model?',
    yes: 'Yes',
    no: 'No',
    note: 'Illustration of the question the skill asks once, up front.',
  },
  commandLabel: 'The command behind it',
  command: 'npx smokejumper review',
} as const;

/* ---------------------------------------------------------------- the report */

export const report = {
  id: 'report',
  kicker: 'The report',
  title: { a: 'Why red, in ', em: 'seconds', b: '.' } satisfies Head,
  body: 'report.html was rebuilt for two readers: the developer who has to fix the run and the teammate who wants to know whether the app is healthy. Plain labels instead of letters in boxes, a legend, and numbers that count what they say.',
  levels: [
    { name: 'Must fix', body: 'Fails the build.' },
    { name: 'Should fix', body: 'Does not fail it. Severity critical, high or medium.' },
    { name: 'Worth a look', body: 'Low and info.' },
    { name: 'Ignored', body: 'Suppressed.' },
  ],
  levelsLabel: 'Four levels, each by word, shape and colour together',
  anatomy: ['Title', 'Where', 'Why', 'What to do'],
  anatomyLabel: 'Every finding reads',
  categoriesLabel: 'Sorted into',
  categories: ['Accessibility', 'Layout', 'Errors', 'Network', 'Links', 'Performance', 'Security', 'Could not be checked'],
  cards: [
    { capture: 'report-overview', title: 'Overview', body: 'The verdict and how much was checked, then one list of what to fix first, each with the element, the amount and a picture where there is one. After an AI review its strongest findings stand in the same list, marked AI.' },
    { capture: 'ai-summary', title: 'AI summary', body: 'After an AI review, a few lines say what to fix first, each with the findings behind it. It is advice: the verdict above it comes from the code checks.' },
    { capture: 'report-routes', title: 'Routes', body: 'Every page, at every screen size. Routes and URLs are counted apart.' },
    { capture: 'report-perf', title: 'Performance', body: 'Slow loads, and the change since the previous run.' },
    { capture: 'report-a11y', title: 'Accessibility', body: 'Filter the findings to Accessibility: importance, element, HTML, the axe link and an Ignore button.' },
  ],
  intro: 'One offline file',
  offline: 'report.html is a single file with no network at view time. Open it from a CI artifact or from disk.',
} as const;

/* ---------------------------------------------------------------- specs */

export const specs = {
  id: 'specs',
  kicker: 'Specs',
  title: { a: 'Specs that explain ', em: 'themselves', b: '.' } satisfies Head,
  body: 'Every spec file smokejumper writes starts with a legend: each field, what it is for, who fills it, and whether a refresh may change it. After each field a tool filled, a # from: mark says where the value came from.',
  marks: [
    { mark: '# from: you', body: 'Yours. A refresh never changes it in place; it proposes the change.' },
    { mark: '# from: plan', body: 'Written by plan from the page: route, url, sources and status. A purpose it wrote with no AI says plan skeleton.' },
    { mark: '# from: ai (claude-code, 2026-12-19)', body: 'Filled by the AI review, with the harness and the day.' },
  ],
  fieldsLabel: 'New spec fields, all optional',
  fields: [
    { name: 'criticality', body: 'high, normal or low: how much a broken page hurts.' },
    { name: 'tags', body: 'Short labels such as auth, checkout, marketing.' },
    { name: 'summary', body: 'What is on the page and who uses it.' },
    { name: 'reviewed', body: 'When the AI last refreshed the spec, and with which model.' },
  ],
  sketchLabel: 'A spec file of the fixture shop, drafted by plan',
  refresh: {
    kicker: 'AI spec refresh',
    title: { a: 'It drafts. It ', em: 'proposes', b: '.' } satisfies Head,
    body: 'With your yes, the same review pass can refresh your specs. A draft has its tool-written fields rewritten in place. An approved spec never changes without your yes, one proposal at a time. Flows are never written in place: every change to a flow is a proposal.',
    commands: [
      { label: 'Refresh the specs that exist', command: 'npx smokejumper plan --refresh' },
      { label: 'Read what the review proposed', command: 'npx smokejumper spec proposals' },
    ],
    proposal: {
      spec: 'products-id',
      status: 'status: approved',
      before: 'criticality: normal',
      after: 'criticality: high',
      waits: 'Waits for your yes. No answer is a no: there is no reject command.',
      accept: 'Accept',
      note: 'Illustration of one proposal.',
    },
    never: 'Never changed by a refresh: checks, budgets, auth, viewports, sources, route, url and status. It never approves a draft.',
  },
} as const;

/* ---------------------------------------------------------------- signed-in safety */

export const safety = {
  id: 'safety',
  kicker: 'Signed-in safety',
  title: { a: 'It will not click ', em: 'log out', b: '.' } satisfies Head,
  body: 'A run that carries your sign-in sends no request of its own to a path such as /users/sign_out, /Account/LogOff or /account/delete. Any letter case. Not as a page to visit, not as a link probe, not at a redirect hop.',
  words: ['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe'],
  wordsLabel: 'A path segment that starts with one of these is never requested',
  route: {
    ok: ['/dashboard', '/orders', '/orders/5', '/settings'],
    skipped: ['/users/sign_out', '/Account/LogOff', '/account/delete'],
    skippedLabel: 'not requested',
  },
  steps: [
    {
      title: 'Sign in once',
      body: 'auth from-chrome copies the sign-in of your running Chrome. auth login opens a window and you sign in by hand. Use a test account.',
    },
    {
      title: 'Crawl signed in',
      body: 'crawl --auth <name> visits every page with one saved sign-in. The app behind the login is finally the app you test.',
    },
    {
      title: 'Skipped, and named',
      body: 'A signed-in run never quietly gets smaller. Every path it kept away from is in the report.',
      output: 'signed-in safety: 3 path(s) were not requested: /Account/LogOff, /account/delete, /users/sign_out',
    },
    {
      title: 'Asked first',
      body: 'No page text or screenshot goes to a model before your yes. A sign-in that was used means every spec change becomes a proposal.',
    },
  ],
  counterLabel: 'paths not requested',
  limit: 'The list reads the path, not the button. A logout behind /session?end=1 is not caught, and the limits are written in the docs.',
  command: 'npx smokejumper crawl http://localhost:3000 --auth user',
} as const;

/* ---------------------------------------------------------------- performance */

export const perf = {
  id: 'perf',
  kicker: 'Performance',
  title: { a: 'Slow is a ', em: 'finding', b: ' now.' } satisfies Head,
  body: 'A page load or a request over 5 s is a warning. Over 10 s it fails the run. A slow page is loaded a second time and fails only if both loads are over.',
  axisLabel: 'Seconds to load',
  ticks: [
    { at: 5, label: 'warns', tone: 'warn' },
    { at: 10, label: 'fails the run', tone: 'fail' },
  ],
  max: 12,
  states: { ok: 'Fine', warn: 'Warning', fail: 'Fails the run' },
  rules: [
    { title: 'Your own origin fails', body: 'A finished request over 10 s to the page\u2019s origin or a configured API origin fails the run.' },
    { title: 'Third parties only warn', body: 'A slow request to another site, and a request that never finishes, warn and never fail.' },
    { title: 'Dev servers are forgiven', body: 'With --dev-server nothing slow fails the run.' },
  ],
  change: {
    title: 'The change since the previous run',
    body: 'The Performance tab shows what moved since the run before.',
    previous: 'previous run',
    current: 'this run',
    note: 'Illustration, not data.',
  },
} as const;

/* ---------------------------------------------------------------- the CLI */

export const cli = {
  id: 'cli',
  kicker: 'The terminal',
  title: { a: 'A CLI you want to ', em: 'watch', b: '.' } satisfies Head,
  body: 'The output used to be plain lines. Now a run opens with a banner, shows live progress, and closes with a summary box. Colour comes from Node itself, with no new dependency, and it honours NO_COLOR.',
  parts: [
    { capture: 'cli-run', title: 'Banner and live progress', body: 'Name and version, target URL, mode, git commit and branch. Then a spinner, a progress bar, the passes now running, and time elapsed and left. Finished passes scroll above with a mark, route, screen size and time.' },
    { capture: 'cli-summary', title: 'The summary box', body: 'The verdict in colour, the Must fix and Should fix counts, the first three fixes, the slowest pages, and a clickable link to the report.' },
  ],
  agents: 'Not a terminal, CI=true, --json or --quiet: you get today\u2019s plain lines, so agents and CI read the same text.',
  hints: {
    since: '0.4.0',
    body: 'Most commands now say what you may want to do next: at most one next: line on stderr (report, logs and comment say none), none with --json, --quiet or in CI, and the report: line stays the last.',
  },
  log: {
    title: 'A run log in your home folder',
    body: 'Eight commands (run, crawl, baseline, plan, review, analyze and the two auth commands) write one JSON line per event to ~/.smokejumper/logs/<run id>.jsonl: time, route, redacted URL, screen size, duration, versions and git commit. Never cookies, headers or state files. The logs command lists the runs, and logs show sorts the passes of one run by time, duration or route. The newest 200 are kept.',
    path: '~/.smokejumper/logs/<run id>.jsonl',
  },
  provenance: {
    title: 'Every run knows where it came from',
    chips: [
      { name: 'git commit', body: 'and branch' },
      { name: 'dirty', body: 'the tree had uncommitted changes, and how many files' },
      { name: 'app version', body: 'from config, package.json, a meta tag or a header' },
    ],
    note: 'The dirty mark shows in the report, the terminal summary, summary.md and the pull request comment. The run never stops for it.',
  },
} as const;

/* ---------------------------------------------------------------- compare, history, run setup (0.4.0) */

/**
 * Sources: packages/cli/CHANGELOG.md (what is built), docs/cli.md (compare, history), docs/analyze.md
 * ("Comparing runs": the rule for fixed, the 3 earlier samples of a trend) and the 0.4 design, sections 3 and 4.
 */
export const compare = {
  id: 'compare',
  kicker: 'Compare and history',
  title: { a: 'Did you break it, or was it ', em: 'like that', b: '?' } satisfies Head,
  chart: {
    key: ['one line for each page', 'dashed: the median of its earlier runs', 'shaded: this run'],
    note: 'Illustration, not data.',
    now: 'this run',
  },
  hook: { a: 'Slower since Tuesday, or just ', em: 'noisy', b: '?' } satisfies Head,
  hookBody: 'A page is set against the median of its own earlier runs, and only once it has 3 of them.',
  body: 'Every run is kept under .smokejumper/runs/. 0.4.0 reads them back. Comparing and the history read files only: no browser, no model, and they never fail a build.',
  parts: {
    label: 'Three things 0.4.0 adds to a run',
    compare: {
      since: '0.4.0',
      title: 'Compare',
      lead: 'The report has a Compare tab. It sets this run against any of up to 10 earlier runs of the same group, or of the same command and address. For any other pair of runs, smokejumper compare takes the two and draws the report again with that comparison first.',
      outcomesLabel: 'What a comparison calls a problem or a page',
      outcomes: [
        { name: 'New', body: 'The run has it, the earlier run did not.' },
        { name: 'Fixed', body: 'Gone, and this run looked for it.' },
        { name: 'Fails the run now', body: 'It did not fail the earlier run, and it fails this one.' },
        { name: 'Slower, faster', body: 'Pages whose load or weight moved by more than the limits analyze uses, in either direction.' },
        { name: 'Not checked', body: 'Gone, but this run did not look: a page, a screen size, a flow, a check or a rule it left out.' },
      ],
      fixed: 'A problem is called fixed only when the later run looked for it: the check ran, with the same sign-in, on the same screen sizes, on a page that loaded, and the run was not cut short. A run --changed that left pages out says so, and calls none of their problems fixed. A pass that comes from checking less is told apart from a fix: the comparison says that the run checked less, and names each problem that failed the earlier run and is gone without being fixed.',
      sample: 'One comparison is one sample of a page\u2019s speed, so a small change is no news. Results of the AI review are not compared.',
      commandsLabel: 'From the terminal',
      lines: ['npx smokejumper compare', 'npx smokejumper compare --with <run>'],
      terminal: 'run, crawl and baseline print one compare: line when there is an earlier run of the same kind, made by the same minor version of smokejumper. In Claude Code, /smokejumper-compare does this job.',
    },
    history: {
      since: '0.4.0',
      title: 'History',
      lead: 'smokejumper history lists the runs of the same kind (one group, or one command and address) over time, oldest first, the latest marked: the verdict, Must fix and Should fix counts, the pages and the median LCP. With --route it shows LCP, CLS, INP and transfer of one route, for each screen size, run by run.',
      trend: 'The Compare tab keeps the same list as a table of up to 20 earlier runs, with a small trend line. The Performance tab sets each page against the median of its own earlier runs once it has 3, and its Since the previous run now lists the pages that got faster too.',
      commandsLabel: 'List the runs',
      lines: ['npx smokejumper history', 'npx smokejumper history --route /checkout'],
    },
    setup: {
      since: '0.4.0',
      title: 'How this run was set up',
      lead: 'On the Overview of report.html, under Run details, a block shows the config file, the screen sizes, the git state and how many settings differ from the default. Open it for every setting, the changed ones first with their default, then the flags of the command and the names of the environment variables that changed the run. It also has the commit, the branch and up to 30 uncommitted files with their status.',
      stored: 'It is written when the run happens, so a report drawn again later shows the setup of that day.',
      secrets: 'The values of headers, credentials and keys are never stored. File names are in report.json, --json and the shareable page, and not in summary.md or the pull request comment.',
    },
    ignore: {
      since: '0.4.0',
      title: 'Ignore, leave out, send',
      lead: 'Each finding has an Ignore button. Say why, and the page writes the command that hides it from the next run. With report --live the page saves it for you, from a small server on your computer. The finding stays in the report, marked as ignored with your reason. What you ignore is kept in one small file that you can review and commit.',
      exclude: 'exclude in the config leaves pages out of every command. A comparison then says not checked for their problems, never fixed.',
      send: 'The file smokejumper-<run id>.html holds its screenshots and request logs, so you can send it alone. Whoever gets it sees the screens of your app: look through it first. report --zip packs the run, without browser traces.',
      commandsLabel: 'From the report to the next run',
      lines: ['npx smokejumper report --live', 'npx smokejumper report --zip'],
    },
  },
} as const;

/** The six slash commands of Claude Code and the names each way of installing gives them (docs/cli.md, "skills"). */
export const slash = {
  names: ['setup', 'qa', 'crawl', 'ai-review', 'compare', 'specs'],
  /** The one line each command file of commands/ has as its description. check-commands compares them with the files. */
  jobs: {
    setup: 'Set the project up for QA (CLI, config, specs folder)',
    qa: 'QA the current change and fix what the code checks find',
    crawl: 'Crawl a running app and report what the code checks find',
    'ai-review': 'Review the pages like a manual tester (wording, layout, UX)',
    compare: 'Compare a run with an earlier one, or list the runs over time',
    specs: 'Write specs for routes that have none, or refresh the ones that are old',
  },
  tableLabel: 'Which install gives which names',
  columns: ['Installed with', 'The skill', 'The commands'],
  rows: [
    ['The Claude Code plugin', '/smokejumper:smokejumper', '/smokejumper:qa, /smokejumper:crawl and the other four'],
    ['npx smokejumper skills install', '/smokejumper', '/smokejumper-qa, /smokejumper-crawl and the other four'],
    ['npx skills add', '/smokejumper', 'None. Type the job after the skill: /smokejumper qa, or /smokejumper crawl <url> ($smokejumper qa in Codex).'],
  ],
  note: 'Typing a command is a yes to that job and to nothing else: every question the skill asks, it still asks. skills install writes them to .claude/commands, for the Claude agent only, and never overwrites one you edited.',
} as const;

/* ---------------------------------------------------------------- tested on public sites */

/*
 * The score is the settled one of two independent reviewers, on nine public sites that need no sign-in. Four more
 * sites were judged for truth only, and are told by kind. The nine are named as tested, never with a list of their faults: named examples
 * come only from the shops and demo apps that are made for testing.
 */
export const tested = {
  id: 'tested',
  kicker: 'Tested on real sites',
  title: { a: 'Judged on thirteen ', em: 'public', b: ' sites.' } satisfies Head,
  body: 'We ran smokejumper on public sites, and two independent reviewers checked what it reported against screenshots of the pages. Here is what got better, what got worse, and the results as they came out.',
  sameLabel: 'The same nine sites, 0.8.0 and then 0.8.1',
  same: [
    { from: '88', to: '89', body: 'of 100 problems that reviewers had listed beforehand were named in the reports. This stayed the same.' },
    { from: '45', to: '45', body: 'of 100 findings of the AI review were useful, each small one counted by itself. The share stayed the same, but there are more of them: about 1,130 now, 860 before. So it names more real faults, and there is more to read.' },
  ],
  roundsLabel: 'The results of 0.8.1',
  rounds: [
    {
      version: 'Nine sites we improved it on',
      score: '80',
      of: '100',
      note: 'The middle of two reviewers, who gave 82.8 and 76.7. In the same sitting 0.8.0 had 84.5 and 79.4: a test over the sites shows no difference in the whole, but the report was less clear and the AI review added less. After this scoring we made the reports shorter and gave each card above low a fix; that has no score of its own. When a repeated fault counts as trivial, it is 75.9 and 69.9. It flatters the tool, because we fixed what we found on these sites.',
      sites: [
        'react.dev',
        'fluent2.microsoft.design',
        'material.angular.dev',
        'demo.realworld.show',
        'academybugs.com',
        'web.dev',
        'carbondesignsystem.com',
        'vuejs.org',
        'with-bugs.practicesoftwaretesting.com',
      ],
    },
    {
      version: 'Four sites it had never seen',
      score: '4',
      of: '8',
      note: '\u201cMust fix\u201d rows that were real, by both reviewers. One was trivial and three were false: they called text cut off that is hidden on purpose, which is fixed since. Of 444 findings of the AI review the reviewers called 209 and 141 real, and three and one false; most others were trivial.',
      sites: ['a calculator', 'a large company', 'an open source project', 'a demo shop'],
    },
  ],
  foundLabel: 'What it found',
  found: [
    { title: 'Pages that slide sideways', body: 'Content wider than a phone screen, so the page moves under your thumb.' },
    { title: 'Dead links and missing files', body: 'Links that answer 404 and pictures that never load, with the page each one is on.' },
    { title: 'What a person would see', body: 'From screenshots alone, two earlier reviewers had listed 144 and 161 problems on the nine sites. The sites have fixed ten since. The reports named about nine in ten of the rest.' },
  ],
  howLabel: 'How we judged',
  how: [
    { title: 'Rules first', body: 'The rules were set before the reports were read, and the labels were sealed before anything was added up.' },
    { title: 'Blind lists', body: 'For the nine sites, earlier reviewers had listed the problems they saw in screenshots before any report existed. What smokejumper missed counts against it. The new sites had no such lists.' },
    { title: 'Every failure checked', body: 'Each problem that fails a run was labelled real, trivial or false, with evidence.' },
  ],
  limits:
    'Limits: sites without sign-in, at most 12 crawled pages each. The two versions were crawled at different hours. The reviewers were Claude models, not people. We picked the sites. The score is that of the thorough AI review; the economy level has none. Setting up the AI review earned about 1 of its 10 points. Of 63 journeys 58 passed on the first run; the others were skipped at a step. The summary on top of the report still says some things more strongly than the report bears out. The sites are not partners of smokejumper and took no part in this.',
} as const;

/* ---------------------------------------------------------------- install */

/** One step of an install path: shell lines to copy, prompts to say to an agent, or a plain note. */
export type InstallStep = {
  label: string;
  lines?: readonly string[];
  prompts?: readonly string[];
  note?: string;
};

/**
 * Two paths, side by side. Sources (all in this repository):
 * the skill install line: docs/quickstart.md "Start from the agent skill"; the prompts: README.md "With a
 * coding agent" and the description in skills/smokejumper/SKILL.md; what the skill does when the CLI is
 * missing: skills/smokejumper/SKILL.md "Check the CLI is there" and docs/quickstart.md; the CLI path:
 * README.md "Install" and docs/quickstart.md steps 1 to 4.
 */
export const install = {
  id: 'install',
  kicker: 'Install',
  title: { a: 'Two ways in, then ', em: 'drop', b: ' in.' } satisfies Head,
  lede: 'Let your coding agent drive it, or run the CLI yourself. Both end at the same report.',
  skill: {
    tag: 'Path A',
    name: 'With your coding agent',
    title: 'Install the skill, then ask',
    steps: [
      {
        label: '1. Install the skill',
        lines: ['npx skills add abhijitbansal/smokejumper --skill smokejumper'],
        note: 'Name the skill. Without --skill the command also installs test-quality, a skill for contributors to this repository.',
      },
      {
        label: '2. Ask your agent',
        prompts: ['QA my change', 'Review the site like a manual tester'],
        note: 'It also runs after you edit UI files in a repo that has a smokejumper.config.yaml.',
      },
      {
        label: '3. It installs what it needs, after asking',
        note: 'The skill carries no CLI and never fetches one from npm by itself. On first use it checks for the CLI. If it is missing, it asks you once, then adds smokejumper as a dev dependency and downloads Chromium, about 300 MB. Only in a folder with a package.json, and never without your yes.',
      },
    ] satisfies InstallStep[],
  },
  cli: {
    tag: 'Path B',
    name: 'The CLI directly',
    title: 'Install, then run',
    steps: [
      { label: '1. Install the package', lines: ['npm i -D smokejumper'] },
      {
        label: '2. Download the browser',
        lines: ['npx playwright@1.64.1 install chromium'],
        note: 'The line names the Playwright version the CLI depends on. With pnpm or Yarn, a bare npx playwright can find another version and download the wrong browser.',
      },
      {
        label: '3. First run',
        lines: ['npx smokejumper init', 'npx smokejumper crawl http://localhost:3000 --dev-server'],
        note: 'Start your app first. The crawl follows your links and checks every page, with no specs needed. It does not follow a link that acts, such as add-to-cart.',
      },
      {
        label: 'Later: give your agent the skill',
        lines: ['npx smokejumper skills install'],
        note: 'Copies the skill into .claude/skills and .agents/skills, the six slash commands into .claude/commands and the reader agent into .claude/agents. It never overwrites a file you edited.',
      },
    ] satisfies InstallStep[],
  },
  needs: 'Needs Node.js 22.18 or later (23.6 or later on the 23 line), Chromium, and git, for impact and run --changed.',
  /**
   * The config that `npx smokejumper init` writes. `excerpt` is the first settings and `block` the start of the `crawl`
   * block of the output of the built CLI, `node packages/cli/dist/cli.js init --print-config`, each a run of its lines,
   * word for word. check-commands.mjs reads each line back against packages/cli/src/init/config-template.ts and
   * packages/spec/src/config-reference.ts.
   */
  config: {
    since: '0.4.0',
    title: 'A config with every setting, commented',
    body: 'npx smokejumper init writes smokejumper.config.yaml with three settings on. Every other setting is there too, commented out at its default, with a line that says what it does. To switch one on, remove the # and the space in front of its line. A block is commented as a whole: toggle the comment of all its lines. Reading the file runs no code, and its first line tells your editor the settings. A command run in a subfolder finds the config of the project.',
    excerptLabel: 'The first settings, as the built CLI prints them',
    excerpt: [
      '# The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.',
      'baseURL: ${PREVIEW_URL:-http://localhost:3000}',
      '# Impact-map adapter for `smokejumper run --changed`: nextjs-app, astro, vite or generic.',
      'framework: generic',
      '# Specs that set `auth: user` use .auth/user.json (git-ignored). The setup script signs in to make it;',
      '# or delete `setup` and `env`, and run `npx smokejumper auth from-chrome user` to copy the sign-in of your Chrome.',
      '# `env` names the variables that the script reads, never their values.',
      'auth:',
      '  user:',
      '    storageState: .auth/user.json',
      '    setup: smokejumper/auth.setup.ts',
      '    env: [SMOKEJUMPER_USER_EMAIL, SMOKEJUMPER_USER_PASSWORD]',
      '',
      '# The folder that holds the spec files.',
      '# specsDir: smokejumper/specs',
      '',
      '# The screens every page is checked at: names, widths in pixels, or a name with a width and a height or ratio.',
      '# viewports: [phone, tablet, windows-16, macbook-16]',
    ],
    blockLabel: 'The start of one block. Remove the first # and space from each line, and these crawl settings are on at their defaults',
    block: [
      '# crawl:',
      '#   # The most pages a crawl visits (1 to 1000).',
      '#   maxPages: 50',
      '#   # A crawl follows links on the origin of its start address only.',
      '#   sameOrigin: true',
      '#   # Path globs a crawl does not visit.',
      '#   exclude: []',
    ],
    guide: 'Every part of the config, with examples',
    printLabel: 'See the current list, for a project that already has a config',
    printLine: 'npx smokejumper init --print-config',
  },
  commands: {
    since: '0.4.0',
    title: 'Six slash commands',
    body: 'For Claude Code: /smokejumper-setup, -qa, -crawl, -ai-review, -compare and -specs. Each is a short file that loads the skill and does one job.',
  },
  copy: 'Copy',
  copied: 'Copied',
  repoLabel: 'smokejumper on GitHub',
  licence: 'Apache-2.0',
  wordmark: 'smokejumper',
} as const;

/* ---------------------------------------------------------------- captures */

export type CaptureId =
  | 'report-overview'
  | 'report-routes'
  | 'report-perf'
  | 'report-a11y'
  | 'cli-run'
  | 'cli-summary'
  | 'spec-legend'
  | 'ai-summary'
  | 'ai-review'
  | 'report-compare'
  | 'report-setup'
  | 'report-ignore'
  | 'cli-compare';

/** What the frame says in words while it has no `src`: a title and one true line about the picture to come. */
export type CaptureCard = { title: string; caption: string };

export type Capture = {
  id: CaptureId;
  /** Width over height of the frame; the frame holds this ratio before any image loads. */
  ratio: number;
  /** For the picture. While `src` is missing the frame is a text card and `alt` is not used. */
  alt: string;
  /** What the real capture must show. Mirrored in site/CAPTURES.md. */
  shows: string;
  /**
   * A file in site/public/captures/. Write it relative, for example './captures/report-overview.webp':
   * the site is served under a sub-path, so a root-absolute path would 404. An .mp4 sets kind to 'video'.
   * Leave it out until the file exists: the frame then shows `card` (site/CAPTURES.md, "Until a src is set").
   */
  src?: string;
  /** Required while `src` is missing (scripts/check-build.mjs fails the build without it). */
  card?: CaptureCard;
  kind?: 'image' | 'video';
  /** The still a video shows until it plays. */
  poster?: string;
};

export const captures: Record<CaptureId, Capture> = {
  'report-overview': {
    id: 'report-overview',
    ratio: 1.6,
    alt: 'The Overview tab of the report in the Day theme: the scanned address, the FAIL verdict, the button that opens the one file to send, the four-level legend (Must fix, Should fix, Worth a look, Ignored), how much was checked (46 of 46 pages, no specs), and the list Fix these first, 6 of 9: a missing picture seen on 5 routes, and a table 541 px past the edge at 375 px on /compare, with a picture of the marked table.',
    shows: 'The Overview tab of a failing run of the fixture shop: the verdict and how much was checked, the file to send, the four-level legend, and the one list of what to fix first with a picture of the element.',
    src: './captures/report-overview.png',
  },
  'report-routes': {
    id: 'report-routes',
    ratio: 1.6,
    alt: 'The Routes tab: 46 routes and 184 page passes. The first route, /perf/slow-load, has 2 must fix and a picture at each of the four screen sizes; over each picture stand its width, the screen (phone, tablet, 16-inch Windows laptop, 16-inch MacBook Pro) and that there is a problem to fix.',
    shows: 'The Routes tab: a route with the result at each of the four screen sizes (375, 768, 1536, 1728) and a thumbnail.',
    src: './captures/report-routes.png',
  },
  'report-perf': {
    id: 'report-perf',
    ratio: 1.6,
    alt: 'The Performance tab: "Since the previous run" says that of 184 checks in both runs none got slower or heavier than the limits. "Slow pages and requests" shows a page that took 12.0 s, then 12.0 s on a second load, and its request, which fail the run, then pages and requests that took 7 s and only warn. Below it the page measures with Google\u2019s limits.',
    shows: 'The Performance tab of a run that has a previous run: slow loads over 5 s and 10 s and the change since the previous run.',
    src: './captures/report-perf.png',
  },
  'report-a11y': {
    id: 'report-a11y',
    ratio: 1.6,
    alt: 'The Findings tab filtered to Accessibility, 6 findings under Should fix. The first is open: a form field with no label on /checkout, with what to do (add a label, or aria-label), the element (#email), the axe guide link, a fold for the picture at each of the four screen sizes, the HTML of the input and an Ignore button.',
    shows: 'The Findings tab filtered to Accessibility with one finding open: importance, element, HTML, the axe help link, the four picture folds and the Ignore button.',
    src: './captures/report-a11y.png',
  },
  'cli-run': {
    id: 'cli-run',
    ratio: 1.45,
    alt: 'A recording of a crawl of the fixture shop in a dark terminal, sped up four times: the banner (smokejumper 0.8.1, the target URL, four screen sizes, the git commit and branch), finished passes scrolling above, the live progress bar with the passes now running, and at the end the summary box with the compare line and the next steps.',
    shows: 'A real terminal recording (video or still) of a crawl of the fixture shop at four screen sizes: banner, finished passes, live progress bar, summary box. Dark terminal.',
    src: './captures/cli-run.mp4',
    kind: 'video',
    poster: './captures/cli-run.png',
  },
  'cli-summary': {
    id: 'cli-summary',
    ratio: 1.45,
    alt: 'The closing summary box of a failing run in a dark terminal: FAIL exit 1, 46 of 46 pages checked, 46 routes at 4 screen sizes, Must fix 7 and Should fix 19, the first three fixes, the three slowest pages, the git commit, the line that compares with the previous run (0 new, 0 fixed, 39 still there), the next step and the report link. Under the box, a note that the copy to send shows the screens of the app.',
    shows: 'The closing summary box of a failing run: the verdict, Must fix and Should fix counts, three fixes, slowest pages, the report link.',
    src: './captures/cli-summary.png',
  },
  'spec-legend': {
    id: 'spec-legend',
    ratio: 1.3,
    alt: 'A spec file in an editor: the legend comment block at the top, then two specs with # from: marks on their fields (you, plan, plan skeleton and ai).',
    shows: 'A spec file in an editor: the legend block at the top and at least one each of # from: you, # from: plan skeleton and # from: ai.',
    src: './captures/spec-legend.png',
  },
  'ai-summary': {
    id: 'ai-summary',
    ratio: 1.6,
    alt: 'The Overview tab after an AI review: the FAIL verdict with 5 problems that must be fixed, a line that says 8 of 8 routes were reviewed with 21 suggestions, and the AI summary (advisory). Its four lines say what to fix first: the table that runs past the edge of a phone, two products that show the specification of a backpack, a product page and a cart with no way to buy or to remove an item, and a missing product picture. Under each line stand the findings it rests on, and a last line names three more that fail the run. Below it the list Fix these first begins.',
    shows: 'The Overview tab after an AI review: the verdict of the code checks, how many routes the AI looked at, and the AI summary with the findings behind each line.',
    src: './captures/ai-summary.png',
  },
  'ai-review': {
    id: 'ai-review',
    ratio: 1.6,
    alt: 'A finding of the AI review, on /cart: the cart lines have no control to change the quantity or remove an item. It has its kind and severity, what was seen, what the visitor loses (a wrong item or amount cannot be corrected before paying), a suggestion (a quantity field and a Remove button), and the two pictures it rests on, with a red box round the cart line on the phone picture. The next finding, on /compare, begins below it.',
    shows: 'Findings of the AI review on the Review tab: for each what was seen, what the visitor loses, a suggestion, and the pictures with a box round the place.',
    src: './captures/ai-review.png',
  },
  // The `card` of the three below is drawn only while `src` is missing.
  'report-compare': {
    id: 'report-compare',
    ratio: 1.6,
    alt: 'The Compare tab of a run that passes after a failing run. A headline says: passes now, but it checked less and judged more softly than the earlier run. Below it: one route was left out by exclude, a flow lost its expectation and a budget was removed. Three findings that failed the earlier run are listed as no longer failing it and not fixed: a broken link whose page was left out, and a flow and a transfer budget that the specs no longer ask for.',
    shows:
      'The Compare tab of a run that passes after a failing run because less is checked (a route left out by exclude, a flow expectation removed, a budget removed): the headline, the lists "Checked less" and "Judged more softly", and the problems that are not fixed and no longer fail.',
    src: './captures/report-compare.png',
    card: {
      title: 'The Compare tab',
      caption: 'A pass that comes from checking less is told apart from a fix: what was left out, and each problem that is not fixed.',
    },
  },
  'report-setup': {
    id: 'report-setup',
    ratio: 1.6,
    alt: 'The block "How this run was set up" on the Overview tab: the config file, the command, the four named screen sizes with their pixels, the routes left out, one setting changed, the commit with no uncommitted changes, the start time, the address, the version (smokejumper 0.8.1) and the run reference. Below it the list of all 73 settings is open, with the changed one, exclude, first.',
    shows:
      'The Overview block "How this run was set up", with the list of all settings open: the config file, the command, the four named screen sizes, the findings ignored, the settings changed, the commit, and the settings with the changed one first. Fixture shop only: no real path, no key.',
    src: './captures/report-setup.png',
    card: {
      title: 'How this run was set up',
      caption: 'The config file, the screen sizes, the commit, the uncommitted files and every setting that made this run, in one block of the Overview.',
    },
  },
  'report-ignore': {
    id: 'report-ignore',
    ratio: 1.6,
    alt: 'The Findings tab filtered to the page /products/3: one card, a picture that the server does not have (404), seen on 5 routes, with the reason, what to do, the pictures and logs of /products/3 and a fold for the 4 other pages. Below it the bar "Findings to ignore" with a reason typed in and the npx smokejumper ignore command to copy.',
    shows:
      'The Findings tab filtered to one page: a card that shows that page first, the fold "Also on 4 other pages", and the bar "Findings to ignore" with a reason and the command to copy.',
    src: './captures/report-ignore.png',
    card: {
      title: 'Ignore from the report',
      caption: 'Filter by a page, pick a finding, say why. The page writes the command.',
    },
  },
  'cli-compare': {
    id: 'cli-compare',
    ratio: 1.45,
    alt: 'The output of npx smokejumper compare, in a dark terminal, for the same two runs: the sentence that the run passes now but checked less and judged more softly, the lists checked less and judged more softly, three findings that are not fixed and not failing now, the lines taken out of two specs, nothing new and nothing fixed, three findings still there, the setting exclude that differs, and the path of the report.',
    shows:
      'A dark terminal with the whole output of `npx smokejumper compare` for a pass that comes from checking less: the headline, checked less, judged more softly, the problems not fixed, the spec lines taken out, the settings that differ and the `report:` line.',
    src: './captures/cli-compare.png',
    card: {
      title: 'compare in the terminal',
      caption: 'What was checked less and what is not fixed, in the same words as the report.',
    },
  },
};

export const footer = {
  line: 'smokejumper is Apache-2.0. This site loads nothing from outside its own files.',
} as const;

const installSteps: readonly InstallStep[] = [...install.skill.steps, ...install.cli.steps];

/** Every command the site shows as a command. scripts/check-commands.mjs checks each against docs/cli.md. */
export const commandLines: string[] = [
  ...gate.modes.map((m) => m.command),
  review.command,
  ...specs.refresh.commands.map((c) => c.command),
  safety.command,
  ...compare.parts.compare.lines,
  ...compare.parts.history.lines,
  install.config.printLine,
  ...installSteps.flatMap((s) => s.lines ?? []),
];

/**
 * Every slash command the site names, one for each way of installing. scripts/check-commands.mjs checks that each
 * has a file in commands/ and, for a job typed after the skill, a row in the "Jobs by first word" table of SKILL.md.
 */
export const slashLines: string[] = slash.names.flatMap((n) => [`/smokejumper-${n}`, `/smokejumper:${n}`, `/smokejumper ${n}`]);

/** Every sentence the site tells a user to say to their agent. scripts/check-commands.mjs checks each against the skill. */
export const promptLines: string[] = installSteps.flatMap((s) => s.prompts ?? []);
