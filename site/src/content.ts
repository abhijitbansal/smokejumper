/**
 * Every word on the site lives in this file. Facts come from README.md, PRODUCT.md,
 * docs/cli.md, docs/review.md and the 0.3 specs; nothing here is invented. Where a
 * line is an illustration (a sample finding, a sample spec), the page labels it so.
 */

export type Head = { a: string; em?: string; b?: string };

export const site = {
  name: 'smokejumper',
  version: '0.3.0',
  repo: 'https://github.com/abhijitbansal/smokejumper',
  license: 'Apache-2.0',
  badge: 'New in 0.3.0',
} as const;

export const nav = {
  links: [
    { label: 'The gate', href: '#gate' },
    { label: 'AI review', href: '#review' },
    { label: 'Report', href: '#report' },
    { label: 'Specs', href: '#specs' },
    { label: 'Safety', href: '#safety' },
    { label: 'CLI', href: '#cli' },
  ],
  cta: { label: 'Install', href: '#install' },
  github: 'GitHub',
} as const;

/* ---------------------------------------------------------------- hero and the drop */

export const hero = {
  kicker: 'smokejumper 0.3.0',
  title: { a: 'The QA pass your coding agent ', em: 'skips', b: '.' } satisfies Head,
  sub: 'It opens every page of your web app in a real browser at phone, tablet and desktop widths, and fails the build on what is broken. Code decides pass or fail.',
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
      title: { a: 'Every page. ', em: 'Three', b: ' widths.' } satisfies Head,
      body: 'Give it a URL and crawl follows your links, no specs needed. Or run the specs you wrote. Each page loads at 375, 768 and 1440 px.',
    },
    {
      id: 'gate',
      kicker: 'The gate',
      title: { a: 'Code ', em: 'decides', b: '.' } satisfies Head,
      body: 'Eight checks run as plain code. The verdict has no model in it and needs no API key.',
    },
    {
      id: 'found',
      kicker: 'Exit code 1',
      title: { a: 'Cut off at ', em: '375', b: ' px.' } satisfies Head,
      body: 'overflow: content cut off or scrolling sideways at one of the widths. It fails the build.',
    },
  ],
  hud: {
    widths: ['375', '768', '1440'],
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
  body: 'smokejumper uses a model only for cache misses and advisory judgments, and never to decide pass or fail. These are the code checks it runs on every page.',
  columns: { check: 'Check', finds: 'What it finds', gates: 'Fails the build' },
  checks: [
    { id: 'overflow', finds: 'Content cut off or scrolling sideways at one of the widths', gates: 'yes', kind: 'gate' },
    { id: 'console', finds: 'Uncaught exceptions, unhandled rejections, console.error', gates: 'yes', kind: 'gate' },
    { id: 'failed-requests', finds: 'Requests to your own origin that fail, answer 4xx or 5xx, or are blocked by CORS', gates: 'yes', kind: 'gate' },
    { id: 'broken-links', finds: 'Links of your own site that answer 400 or more', gates: 'yes', kind: 'gate' },
    { id: 'a11y', finds: 'axe-core violations (WCAG 2.2 AA)', gates: 'critical and serious', kind: 'gate' },
    { id: 'duplicate-requests', finds: 'The same API call sent twice within a second', gates: 'yes, except with --dev-server', kind: 'gate' },
    { id: 'perf', finds: 'Nine audits (heavy pages, large scripts, slow calls) and your own budgets', gates: 'a page load or a request over 10 s; budgets, if you opt in', kind: 'gate' },
    { id: 'security', finds: 'Secrets in URLs and pages, weak cookies, missing headers, open CORS', gates: 'never (advisory)', kind: 'advisory' },
  ],
  counter: { value: '0', label: 'model calls in the verdict' },
  modes: [
    {
      title: 'Crawl',
      body: 'No specs to start. It follows your links and checks every page.',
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
  ],
  facts: [
    { title: 'Made for agents', body: 'A bundled skill lets Claude Code, Codex or Cursor run it, read report.json, fix and rerun. Nothing prompts.' },
    { title: 'Evidence, redacted', body: 'report.html links each finding to its screenshot, trace and requests. Known secret shapes are masked.' },
    { title: 'Works behind a login', body: 'auth from-chrome copies the sign-in of your running Chrome; auth login opens a window instead.' },
  ],
} as const;

/* ---------------------------------------------------------------- AI review */

export const review = {
  id: 'review',
  kicker: 'AI review',
  badge: 'Partly new in 0.3.0',
  title: { a: 'A manual tester\u2019s ', em: 'eye', b: ' after every run.' } satisfies Head,
  body: 'Code checks catch what a rule can describe. For wording, a layout that looks wrong or a confusing page, your coding agent\u2019s own model reviews the screenshots. In 0.3 the skill does it after every QA run, and it asks first.',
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
      title: 'Screenshots, judged',
      body: 'Routes with problems come first. Every route it left out is named, and several URLs of one pattern route can be reviewed.',
      aside: 'The report says whether the review ran and what it covered.',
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
    { capture: 'report-overview', title: 'Overview', body: 'The verdict first, then the fixes that matter. A leaked secret is Should fix, with a callout, even on a pass.' },
    { capture: 'report-routes', title: 'Routes', body: 'Every page, at every width. Routes and URLs are counted apart.' },
    { capture: 'report-perf', title: 'Performance', body: 'Slow loads, and the change since the previous run.' },
    { capture: 'report-a11y', title: 'Accessibility', body: 'Its own section: impact, element, HTML and the axe link.' },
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
    { mark: '# from: plan skeleton', body: 'Drafted by plan from the route.' },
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
  sketch: [
    { text: '# legend: each field, who fills it, may a refresh change it', tone: 'legend' },
    { text: 'products-id:', tone: 'key' },
    { text: '  route: /products/[id]', tone: 'plain', mark: '# from: you' },
    { text: '  url: /products/1', tone: 'plain', mark: '# from: plan skeleton' },
    { text: '  purpose: Show one product with price and add-to-cart.', tone: 'plain', mark: '# from: you' },
    { text: '  criticality: high', tone: 'plain', mark: '# from: ai (claude-code, 2026-12-19)' },
    { text: '  tags: [shop]', tone: 'plain', mark: '# from: ai (claude-code, 2026-12-19)' },
  ],
  refresh: {
    kicker: 'AI spec refresh',
    title: { a: 'It drafts. It ', em: 'proposes', b: '.' } satisfies Head,
    body: 'The same review pass can refresh your specs. A draft has its tool-written fields rewritten in place. An approved spec never changes without your yes, one proposal at a time. Flows are never written in place: every change to a flow is a proposal.',
    commands: [
      { label: 'Refresh the specs that exist', command: 'npx smokejumper plan --refresh' },
      { label: 'Read what the review proposed', command: 'npx smokejumper spec proposals' },
    ],
    proposal: {
      spec: 'products-id',
      status: 'status: approved',
      before: 'criticality: normal',
      after: 'criticality: high',
      waits: 'Waits for your yes. No answer is a no.',
      accept: 'Accept',
      reject: 'Reject',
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
      output: 'signed-in safety: 3 path(s) were not requested: /account/delete, /users/sign_out, /Account/LogOff',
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
  body: 'A page load or a request over 5 s is a warning. Over 10 s it fails the run.',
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
  log: {
    title: 'A run log in your home folder',
    body: 'Every command writes one JSON line per event to ~/.smokejumper/logs/<run id>.jsonl: time, route, redacted URL, screen size, duration, versions and git commit. Never cookies, headers or state files. A logs command lists the runs and sorts them by duration, route or time. The newest 200 are kept.',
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

/* ---------------------------------------------------------------- 0.4 teaser */

export const next = {
  id: 'next',
  kicker: 'Coming in 0.4.0',
  title: { a: 'Every run you have ever ', em: 'made', b: '.' } satisfies Head,
  body: 'Every run is already kept under .smokejumper/runs/. Today, analyze compares one run with the one before it. Next: keep the performance of every past run and compare across all of them.',
  items: [
    'Per route and screen size: LCP, CLS, INP, transfer and slow requests, over time',
    'Compare any two runs by id',
    'A trend chart in the report',
  ],
  hook: { a: 'Slower since Tuesday, or just ', em: 'noisy', b: '?' } satisfies Head,
  hookBody: 'A trend needs several runs of a route before it calls a change.',
  sealed: 'Planned. Not built yet.',
  chartNote: 'Illustration, not data.',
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
        note: 'It also runs after you edit UI files in a repo that has a smokejumper.config.ts.',
      },
      {
        label: '3. It installs what it needs, after asking',
        note: 'The skill carries no CLI and never fetches one from npm by itself. On first use it checks for the CLI. If it is missing, it asks you once, then adds smokejumper as a dev dependency and downloads Chromium, roughly 200 MB. Only in a folder with a package.json, and never without your yes.',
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
        lines: ['npx playwright install chromium'],
      },
      {
        label: '3. First run',
        lines: ['npx smokejumper init', 'npx smokejumper crawl http://localhost:3000 --dev-server'],
        note: 'Start your app first. The crawl follows your links and checks every page, with no specs needed.',
      },
      {
        label: 'Later: give your agent the skill',
        lines: ['npx smokejumper skills install'],
        note: 'Copies the skill into .claude/skills and .agents/skills. It never overwrites a file you edited.',
      },
    ] satisfies InstallStep[],
  },
  needs: 'Needs Node.js 22.18 or later (23.6 or later on the 23 line), Chromium, and git, for impact and run --changed.',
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
  | 'ai-review';

export type Capture = {
  id: CaptureId;
  /** Width over height of the frame; the frame holds this ratio before any image loads. */
  ratio: number;
  alt: string;
  /** What the real capture must show. Mirrored in site/CAPTURES.md. */
  shows: string;
  /**
   * Swap in the real capture with one line: set src to a file in site/public/captures/,
   * for example '/captures/report-overview.webp' (or an .mp4 and set kind to 'video').
   */
  src?: string;
  kind?: 'image' | 'video';
};

export const captures: Record<CaptureId, Capture> = {
  'report-overview': {
    id: 'report-overview',
    ratio: 1.6,
    alt: 'The Overview tab of the rebuilt report in the Day theme: the scanned address, the FAIL verdict, the four-level legend (Must fix, Should fix, Worth a look, Ignored) and the first fixes.',
    shows: 'The Overview tab of a failing run of the fixture shop: the verdict line, the four-level legend, the first fixes.',
    src: './captures/report-overview.png',
  },
  'report-routes': {
    id: 'report-routes',
    ratio: 1.6,
    alt: 'The Routes tab: each route with a result box at 375, 768 and 1440 px and a thumbnail of the page at each size.',
    shows: 'The Routes tab: routes with the result at each of the three widths and a thumbnail.',
    src: './captures/report-routes.png',
  },
  'report-perf': {
    id: 'report-perf',
    ratio: 1.6,
    alt: 'The Performance tab: "Since the previous run" lists six page and screen-size results that got heavier, each with its transfer and the rise, and "Slow pages and requests" shows a page that took 12 s and fails the run, then one that took 7 s and only warns.',
    shows: 'The Performance tab of a run that has a previous run: slow loads over 5 s and 10 s and the change since the previous run.',
    src: './captures/report-perf.png',
  },
  'report-a11y': {
    id: 'report-a11y',
    ratio: 1.6,
    alt: 'The Accessibility finding on the Findings tab, open: a critical missing form label on /checkout, with the element (#email), the axe how-to-fix link and the HTML of the input.',
    shows: 'The Accessibility section with one finding open: impact, element, HTML and the axe help link.',
    src: './captures/report-a11y.png',
  },
  'cli-run': {
    id: 'cli-run',
    ratio: 1.45,
    alt: 'A recording of a crawl of the fixture shop in a 100-column terminal, sped up four times: the banner (smokejumper 0.3.0, the target URL, the git commit and branch), finished passes scrolling above, and the live progress bar with the passes now running.',
    shows: 'A real terminal recording (video or still) of a crawl of the fixture shop: banner, finished passes, live progress bar. Dark terminal, 100 columns.',
    src: './captures/cli-run.mp4',
    kind: 'video',
  },
  'cli-summary': {
    id: 'cli-summary',
    ratio: 1.45,
    alt: 'The closing summary box of a failing run in a dark terminal: FAIL exit 1, Must fix 8 and Should fix 8, the first three fixes, the three slowest pages, the git commit and the report link.',
    shows: 'The closing summary box of a failing run: the verdict, Must fix and Should fix counts, three fixes, slowest pages, the report link.',
    src: './captures/cli-summary.png',
  },
  'spec-legend': {
    id: 'spec-legend',
    ratio: 1.3,
    alt: 'A spec file in an editor: the legend comment block at the top, then two specs with a # from: mark after each field (you, plan, plan skeleton and ai).',
    shows: 'A spec file in an editor: the legend block at the top and at least one each of # from: you, # from: plan skeleton and # from: ai.',
    src: './captures/spec-legend.png',
  },
  'ai-review': {
    id: 'ai-review',
    ratio: 1.6,
    alt: 'The AI review (advisory) section of the report: what the AI looked at (25 routes in the pack, 25 reported as reviewed, 11 left out of the pack) and the first findings with route, kind, title, detail and evidence.',
    shows: 'The AI review (advisory) section of a report: the routes reviewed, the routes left out, and the findings.',
    src: './captures/ai-review.png',
  },
};

export const placeholder = {
  label: 'Capture to come',
  idLabel: 'capture',
} as const;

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
  ...installSteps.flatMap((s) => s.lines ?? []),
];

/** Every sentence the site tells a user to say to their agent. scripts/check-commands.mjs checks each against the skill. */
export const promptLines: string[] = installSteps.flatMap((s) => s.prompts ?? []);
