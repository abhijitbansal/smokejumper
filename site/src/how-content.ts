/**
 * Every word of the How it works page lives here (the other pages: content.ts and try-content.ts). The facts were read
 * from packages/{cli,core,spec,checks,report}/src and from real runs of the built CLI on fixtures/buggy-shop.
 * scripts/check-commands.mjs checks each command; scripts/check-build.mjs checks that the words are in the markup.
 */

import type { Head } from './content';

/** The release this page describes. check-commands fails when it is not the pin of try-content.ts. */
export const HOW_PIN = '0.10.0';

export const howMeta = {
  title: `How smokejumper ${HOW_PIN} works`,
  description:
    'How smokejumper is built and what it does on your computer: what must be installed, the parts and how they fit, one command from start to exit code, every file it writes, how a crawl finds pages, when a model is used and how two runs are compared.',
} as const;

export const howHero = {
  kicker: `How it works \u00b7 smokejumper ${HOW_PIN}`,
  title: { a: 'What it does on your ', em: 'computer', b: '.' } satisfies Head,
  sub: 'A command-line program, one headless Chromium and a folder of files. This page follows a run from the command to the exit code, with the diagrams and the folder layout.',
  chips: ['Node 22.18 or later', 'Chromium, about 300 MB to download', 'No server, no account'],
} as const;

export const howToc = {
  label: 'On this page',
  items: [
    { id: 'needs', label: 'What it needs' },
    { id: 'parts', label: 'The parts' },
    { id: 'command', label: 'One command' },
    { id: 'files', label: 'Files it writes' },
    { id: 'config', label: 'The config' },
    { id: 'crawl', label: 'The crawl' },
    { id: 'page', label: 'One page' },
    { id: 'verdict', label: 'Pass or fail' },
    { id: 'model', label: 'The model' },
    { id: 'compare', label: 'Comparing runs' },
    { id: 'limits', label: 'Limits' },
  ],
} as const;

/* ---------------------------------------------------------------- diagram data */

export type Actor = { id: string; name: string };
/** One arrow. `from` equal to `to` is work the actor does on its own. */
export type SeqStep = { from: string; to: string; text: string };
export type SequenceData = { caption: string; actors: readonly Actor[]; steps: readonly SeqStep[] };

export type FlowNode = {
  title: string;
  body?: string;
  items?: readonly string[];
  /** what the arrow into this box does */
  via?: string;
  optional?: boolean;
  /** one box below this one, with its own arrow */
  then?: FlowNode;
};
export type FlowData = { caption: string; lanes: readonly (readonly FlowNode[])[] };

/** `keep`: what to do with it in git. `by`: the command that makes it. */
export type TreeRow = { depth: number; name: string; what: string; by?: string; keep?: string };
export type TreeData = { caption: string; rows: readonly TreeRow[] };

export const textAlternative = { steps: 'The diagram as a list of steps', boxes: 'The diagram as a list' } as const;
export const treeColumns = { by: 'made by', keep: 'git' } as const;
export const selfWord = 'on its own';

/* ---------------------------------------------------------------- 1. what must be there */

/** A card: a name, a sentence, and under it a piece of the config or commands to copy. */
export type Need = { name: string; body: string; yaml?: readonly string[]; lines?: readonly string[] };

export const needs = {
  id: 'needs',
  kicker: 'Before the first run',
  title: { a: 'Node, one Chromium and a running ', em: 'app', b: '.' } satisfies Head,
  body: 'npm is enough. You do not need pnpm or Yarn.',
  required: [
    {
      name: 'Node.js 22.18 or later',
      body: 'On the 23 line, 23.6 or later. Node reads TypeScript files itself from these versions, which is how the CLI loads your sign-in script. On an older Node it exits with code 2 and prints the version it found.',
      lines: ['node -v'],
    },
    {
      name: 'The package',
      body: 'A dev dependency of your app. It brings Playwright 1.64.1 with it, but not the browser.',
      lines: [`npm i -D smokejumper@${HOW_PIN}`],
    },
    {
      name: 'The Playwright Chromium build',
      body: 'Chrome for Testing 156, fetched once. It is two browsers and FFmpeg: the headless shell that runs use, and a full Chromium for the sign-in window. About 300 MB to download and 570 MB on disk, measured on a Mac with Apple silicon. Playwright keeps it in a cache folder that other projects share: `~/Library/Caches/ms-playwright` on a Mac, `~/.cache/ms-playwright` on Linux, `%LOCALAPPDATA%\\ms-playwright` on Windows. `PLAYWRIGHT_BROWSERS_PATH` moves it.',
      lines: ['npx playwright@1.64.1 install chromium'],
    },
    {
      name: 'A running app',
      body: 'smokejumper does not start your app. Start it yourself, or point at a preview deploy. Any HTTP answer within 10 seconds counts as running.',
    },
  ] satisfies Need[],
  optionalLabel: 'Needed only for one job',
  optional: [
    { name: 'git', body: 'For `impact` and `run --changed`. With git the report also names the commit and the branch.' },
    {
      name: 'An API key',
      body: 'For plain-English flow steps the first time, and for advisory judgments by the CLI. `SMOKEJUMPER_API_KEY`, or a model on your own machine, which needs no key.',
    },
    { name: 'Lighthouse 13', body: 'For `--lighthouse`. Install it beside smokejumper.' },
    { name: 'Your own Chrome, 144 or later', body: 'For `auth from-chrome`, which copies a sign-in out of it. It asks Chrome, and Chrome asks you.' },
  ] satisfies Need[],
} as const;

/* ---------------------------------------------------------------- 2. the parts */

export const parts = {
  id: 'parts',
  kicker: 'The parts',
  title: { a: 'One program, one browser, your ', em: 'files', b: '.' } satisfies Head,
  body: 'There is no smokejumper server. Nothing runs when the command has ended.',
  architecture: {
    caption: 'Who talks to whom during a run',
    lanes: [
      [{ title: 'You, or your coding agent', body: 'Types the command. Reads `report.json` and `report.html`.' }],
      [
        {
          title: 'The smokejumper CLI',
          via: 'a command line, then an exit code',
          body: 'One Node process.',
          items: ['spec: config and specs', 'core: browser and findings', 'checks: the code checks', 'report: the report files', 'impact: diff to specs', 'ai: model client and flows'],
        },
      ],
      [
        {
          title: 'One headless Chromium',
          via: 'the CLI drives it, through Playwright',
          body: 'A fresh context for each page at each width.',
          then: { title: 'Your app', via: 'HTTP, as a visitor would', body: 'On your machine or a preview deploy.' },
        },
        { title: 'Files on your disk', via: 'the CLI writes the run and reads earlier ones', body: 'Config, specs, baseline, run folders and logs.' },
        { title: 'A model', via: 'the CLI calls it only with a key', optional: true, body: 'An OpenAI-compatible endpoint. It never decides pass or fail.' },
      ],
    ],
  } satisfies FlowData,
  packagesNote: 'The source is seven packages in one repository. Only `smokejumper` is published: it holds the other six. A package imports only from below it, and each box names what it imports. A test fails the build on any other import.',
  packages: {
    caption: 'The package graph',
    lanes: [
      [{ title: 'smokejumper', body: 'The CLI. Imports all six.' }],
      [
        { title: 'checks', body: 'Imports core and spec.' },
        { title: 'ai', body: 'Imports core and spec.' },
        { title: 'report', body: 'Imports core.' },
        { title: 'impact', body: 'Imports spec only.' },
      ],
      [{ title: 'core', body: 'The runner and the findings. Imports spec, and none of checks, ai, impact or report.' }],
      [{ title: 'spec', body: 'The spec parser and the config. Imports no other package.' }],
    ],
  } satisfies FlowData,
  rule: '`checks` never imports `ai`. The code that decides pass or fail cannot reach a model.',
} as const;

/* ---------------------------------------------------------------- 3. one command */

export const command = {
  id: 'command',
  kicker: 'From start to end',
  title: { a: 'One command, one exit ', em: 'code', b: '.' } satisfies Head,
  body: 'The same path for `run`, `crawl` and `baseline`. A config file is found by looking in the current folder, then in each folder above it, up to the one that holds `.git`. `--config` names one and nothing is searched.',
  line: 'npx smokejumper crawl http://localhost:3000',
  sequence: {
    caption: 'What the CLI does, from the arguments to the exit code',
    actors: [
      { id: 'you', name: 'You or agent' },
      { id: 'cli', name: 'CLI' },
      { id: 'disk', name: 'Your disk' },
      { id: 'browser', name: 'Chromium' },
      { id: 'app', name: 'Your app' },
    ],
    steps: [
      { from: 'you', to: 'cli', text: 'runs a command' },
      { from: 'cli', to: 'cli', text: 'checks the Node version and the flags. An unknown flag or command ends here with exit 2' },
      { from: 'cli', to: 'disk', text: 'finds the config, then loads the specs, the sign-ins and the baseline' },
      { from: 'cli', to: 'app', text: 'asks whether the app answers, for at most 10 seconds' },
      { from: 'cli', to: 'disk', text: 'reads the git commit, makes the run folder and names it in latest.txt' },
      { from: 'cli', to: 'browser', text: 'starts one headless Chromium' },
      { from: 'browser', to: 'app', text: 'loads the pages, several at a time, and runs the checks on each' },
      { from: 'browser', to: 'cli', text: 'hands back findings, screenshots and request logs' },
      { from: 'cli', to: 'cli', text: 'merges the findings, applies suppressions, ignores and the baseline, and decides which fail the run' },
      { from: 'cli', to: 'disk', text: 'writes report.json, report.html, junit.xml and summary.md. The run log has had a line written at each stage' },
      { from: 'cli', to: 'you', text: 'prints the verdict, a compare: line when there is an earlier run, next: steps and last the report: path' },
      { from: 'cli', to: 'you', text: 'exits with 0, 1, 2 or 3' },
    ],
  } satisfies SequenceData,
} as const;

/* ---------------------------------------------------------------- 4. files */

export const files = {
  id: 'files',
  kicker: 'On your disk',
  title: { a: 'Two folders in your project, one in your ', em: 'home', b: '.' } satisfies Head,
  body: '`init` writes the starter files. It never overwrites one, and adds `**/.smokejumper/runs/` and `.auth/` to `.gitignore`. Every run makes a new folder under `.smokejumper/runs/`, named by the time in UTC.',
  project: {
    caption: 'In your project, after init, two crawls and a compare',
    rows: [
      { depth: 0, name: 'smokejumper.config.yaml', by: 'init', keep: 'commit', what: 'The settings.' },
      { depth: 0, name: 'smokejumper/', by: 'init', keep: 'commit', what: 'What your team writes and reviews.' },
      { depth: 1, name: 'specs/', by: 'init', keep: 'commit', what: 'One file per route, or many in one. `init` writes `specs.yaml` with the field guide and no spec.' },
      { depth: 1, name: 'auth.setup.ts', by: 'init', keep: 'commit', what: 'A script that signs in, for specs that need it.' },
      { depth: 1, name: 'baseline.json', by: 'baseline', keep: 'commit', what: 'Findings you accepted. They no longer fail a run.' },
      { depth: 0, name: '.auth/', by: 'auth login, auth from-chrome', keep: 'ignore', what: 'Saved sign-ins. A live session: never share it.' },
      { depth: 0, name: '.smokejumper/cache/', by: 'run', keep: 'commit', what: 'The action cache: flow steps a model resolved once, replayed with no model.' },
      { depth: 0, name: '.smokejumper/runs/', by: 'run, crawl, baseline', keep: 'ignore', what: 'One folder per run. It can hold page content and session cookies.' },
      { depth: 1, name: 'latest.txt', by: 'each run', keep: 'ignore', what: 'The id of the newest run. `plan --pack` and `plan --refresh` move it too.' },
      { depth: 1, name: '20261221-155215-0543/', by: 'crawl', keep: 'ignore', what: 'The run id: day, time and four random characters, with your user name unless you turn it off.' },
      { depth: 2, name: 'report.json', what: 'The data: findings, pages, settings. Agents read this.' },
      { depth: 2, name: 'report.html', what: 'The same for people, in one offline file.' },
      { depth: 2, name: 'smokejumper-\u2026.html', what: 'The page with its screenshots and logs inside, to send. It shows the screens of your app.' },
      { depth: 2, name: 'junit.xml, summary.md', what: 'For a test reporter and for a pull request.' },
      { depth: 2, name: 'screenshots/', what: 'Each page at each width, the whole page, the top slices of a long page, and a marked picture of each finding that names an element.' },
      { depth: 2, name: 'snapshots/', what: 'The text of each page.' },
      { depth: 2, name: 'requests/', what: 'The request log of each page.' },
      { depth: 2, name: 'traces/', what: 'A Playwright trace, kept only for a page with a finding that is not suppressed and not only a security one.' },
      { depth: 2, name: 'compare.json', by: 'compare', what: 'Which earlier run the page compares with.' },
    ],
  } satisfies TreeData,
  home: {
    caption: 'In your home folder',
    rows: [
      { depth: 0, name: '~/.smokejumper/logs/', by: 'eight commands', keep: 'not in a repo', what: '`run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome` and `auth login`. Readable by you only. The newest 200 are kept. `SMOKEJUMPER_LOG_DIR` moves it.' },
      { depth: 1, name: '20261221-155215-0543.jsonl', what: 'One JSON line per event: time, route, address with secrets removed, width, duration. No cookies and no headers.' },
    ],
  } satisfies TreeData,
  skillsLine: 'npx smokejumper skills install',
  skills: {
    caption: 'What skills install writes at your repository root',
    rows: [
      { depth: 0, name: '.claude/skills/smokejumper/', by: 'skills install', keep: 'your choice', what: '`SKILL.md`, its references and a marker file. Claude Code reads it.' },
      { depth: 0, name: '.agents/skills/smokejumper/', by: 'skills install', keep: 'your choice', what: 'The same files, for agents that read this folder.' },
      { depth: 0, name: '.claude/commands/', by: 'skills install', keep: 'your choice', what: 'Six files, `smokejumper-setup.md` to `smokejumper-specs.md`, and `.smokejumper.json`, which records what was written. A file you edited is never overwritten.' },
      { depth: 0, name: '.claude/agents/', by: 'skills install', keep: 'your choice', what: '`smokejumper-reader.md`, the helper that reads the pages of an AI review, and its `.smokejumper.json`. It can only read and write files.' },
    ],
  } satisfies TreeData,
} as const;

/* ---------------------------------------------------------------- the config */

/** check-commands.mjs checks each setting named in a `yaml` block against the config reference of packages/spec. */
export const config = {
  id: 'config',
  kicker: 'The settings',
  title: { a: 'One file, one setting you must ', em: 'give', b: '.' } satisfies Head,
  body: 'One YAML file at the root of your app, `smokejumper.config.yaml`. Reading it runs no code. It still decides which address is opened, which headers are sent, which environment variables are read and which sign-in script runs, so look at a config from a stranger before you run it.',
  cards: [
    {
      name: 'The smallest config',
      body: '`baseURL`, the address of your app, is the only setting you must give. Every other one can be left out.',
      yaml: ['baseURL: http://localhost:3000'],
    },
    {
      name: 'Addresses and secrets',
      body: '`${NAME}` reads an environment variable. `${NAME:-text}` gives `text` when the variable is unset or empty. Without the `:-`, an unset or empty variable stops the command with an error that names it.',
      yaml: ['baseURL: ${PREVIEW_URL:-http://localhost:3000}'],
    },
    {
      name: 'Screens',
      body: 'An entry is a built-in screen, a width in pixels, or a screen of your own with a name and a size. Your list replaces the four defaults: phone, tablet, windows-16 and macbook-16.',
      yaml: ['viewports:', '  - phone', '  - 1280', '  - name: kiosk', '    width: 1080', '    height: 1920'],
    },
    {
      name: 'Leave out, or hide',
      body: '`exclude` leaves pages out: no command visits or checks them. `ignore` hides one finding: the page is still checked, and the finding is listed with your reason and does not fail the run.',
      yaml: ['exclude:', '  - /blog/**', 'ignore:', '  - check: console', '    match: ResizeObserver', '    reason: Noise from a widget.'],
    },
    {
      name: 'Sign-in',
      body: 'A spec with `auth: user` uses this sign-in. `storageState` is the saved state: keep it out of git. `setup` is a script that makes it, and `env` names the variables it reads. To sign in with `auth from-chrome` or `auth login` instead, leave both out.',
      yaml: ['auth:', '  user:', '    storageState: .auth/user.json', '    setup: smokejumper/auth.setup.ts', '    env: [SMOKEJUMPER_USER_EMAIL, SMOKEJUMPER_USER_PASSWORD]'],
    },
    {
      name: 'A protected preview and an API',
      body: '`http.headers` go to the origin of your app only. `apiOrigins` names an API on another host, so a failed request to it is a finding. It gets no headers.',
      yaml: ['http:', '  headers:', '    x-preview-key: ${PREVIEW_KEY}', 'apiOrigins:', '  - https://api.example.com'],
    },
    {
      name: 'What fails a run',
      body: 'Two things fail a run only when you say so. `checks.a11y.gate`: an accessibility violation that axe calls critical or serious. `perf.gateBudgets`: a budget of an approved spec.',
      yaml: ['checks:', '  a11y:', '    gate: true', 'perf:', '  gateBudgets: true'],
    },
    {
      name: 'Limits and cost',
      body: 'A crawl visits at most `crawl.maxPages` pages, 50 by default. `budget` caps the model spend and the minutes of one run: 0.5 US dollars and 10 minutes by default.',
      yaml: ['crawl:', '  maxPages: 200', 'budget:', '  maxUsdPerRun: 2', '  maxMinutes: 20'],
    },
    {
      name: 'What a crawl leaves alone',
      body: 'A link whose query acts, such as `?add-to-cart=5`, is not visited. A `crawl.excludeQuery` list of your own replaces the default one. `crawl.robots` is `auto`: robots.txt is obeyed only on a site that is not your `baseURL`. `respect` and `ignore` set it either way.',
      yaml: ['crawl:', '  excludeQuery:', '    - add-to-cart', '    - action=delete', '  robots: respect'],
    },
    {
      name: 'Three quoting traps',
      body: 'Use single quotes round a glob that starts with `*`, or YAML reads a reference. Round a `${NAME}` inside `[ ]`. And round a version, or `1.4` is a number.',
      yaml: ['exclude:', "  - '**/preview'", "apiOrigins: ['${API_ORIGIN}']", 'app:', "  version: '1.4'"],
    },
    {
      name: 'Where it is, and help',
      body: 'It is looked for in the current folder, then, in a git repository, in each folder above up to the one with `.git`. `--config` names another file. The first line of the file gives your editor the setting names. This prints every setting and writes nothing:',
      lines: ['npx smokejumper init --print-config'],
    },
    {
      name: 'Coming from a TypeScript config',
      body: 'A `smokejumper.config.ts` (or `.mts`, `.mjs`, `.js`) is no longer read. With no YAML file beside it, a command stops and says so. Run `smokejumper init` and copy your settings over: `process.env.NAME` becomes `${NAME}`.',
    },
  ] satisfies Need[],
  more: 'Every setting and every rule: docs/config.md',
} as const;

/* ---------------------------------------------------------------- 5. the crawl */

export const crawl = {
  id: 'crawl',
  kicker: 'How a crawl finds pages',
  title: { a: 'It follows links, round after ', em: 'round', b: '.' } satisfies Head,
  body: 'It starts at the address you give and reads the links of each page it checks. It never clicks, types or submits.',
  sequence: {
    caption: 'The rounds of a crawl',
    actors: [
      { id: 'cli', name: 'CLI' },
      { id: 'browser', name: 'Chromium' },
      { id: 'app', name: 'Your app' },
    ],
    steps: [
      { from: 'cli', to: 'app', text: 'probes the start address with a plain HTTP request' },
      { from: 'cli', to: 'browser', text: 'round 1: that page at each screen size' },
      { from: 'browser', to: 'app', text: 'loads it and runs the checks' },
      { from: 'browser', to: 'cli', text: 'returns the links it saw at the widest width' },
      { from: 'cli', to: 'cli', text: 'sorts them and drops other origins, excluded paths and links that act' },
      { from: 'cli', to: 'app', text: 'probes each remaining link: it must answer under 400 with HTML' },
      { from: 'cli', to: 'browser', text: 'the next round: every link that passed and is not visited yet' },
      { from: 'cli', to: 'cli', text: 'repeats until no new page is left or the page limit is reached' },
    ],
  } satisfies SequenceData,
  rules: [
    { name: 'Same origin only', body: 'A link to another host, port or scheme is not visited and gets no request. A start address that redirects within the same site, such as http to https, moves the crawl there.' },
    { name: 'Every address counts', body: 'Each distinct path and query is a page. `/products/1` and `/products/2` are two pages: a crawl has no limit per route. `/about` and `/about/` are one when they answer with the same page. The part after `#` is ignored.' },
    { name: 'A page limit', body: '50 pages, or `--max-pages` up to 1000. At the limit it prints `page limit reached: checked N pages and found at least M more`.' },
    { name: 'Excluded paths', body: 'A path whose last part starts with `logout`, `log-out`, `signout` or `sign-out`, and whatever `exclude`, `--exclude` and `crawl.exclude` list.' },
    { name: 'Links that act', body: 'A link whose query makes a visit do something, such as `?add-to-cart=5` or `?action=delete`, is not visited. `crawl.excludeQuery` sets the list.' },
    { name: 'robots.txt', body: 'A crawl of a site that is not your `baseURL`, also one with no config, obeys its robots.txt and says how many links it left out. `--ignore-robots` checks them.' },
    { name: 'Signed in', body: 'A run with a sign-in sends no request of its own to a logout or delete path, not as a page, not as a probe and not at a redirect. The report names each one.' },
    { name: 'A login wall', body: 'A link that lands on a login page is checked as the login page, and the report says so.' },
    { name: 'Several pages at once', body: 'Between 2 and 8 page loads run together, by the number of processors. `concurrency` in the config sets 1 to 16.' },
    { name: 'Links are probed too', body: 'The `broken-links` check asks each link of your site for its status, and reports 400 or more, except 401.' },
  ],
} as const;

/* ---------------------------------------------------------------- 6. one page */

export const page = {
  id: 'page',
  kicker: 'One page at one width',
  title: { a: 'A clean browser context each ', em: 'time', b: '.' } satisfies Head,
  body: 'No page sees the cookies or storage left by another. Below 768 px the context is a phone: 812 px high, touch on. A wider window has the height of its screen: 1024 for the tablet, 960 and 1117 for the laptops, else 900.',
  sequence: {
    caption: 'The pass over one page at one width',
    actors: [
      { id: 'cli', name: 'CLI' },
      { id: 'context', name: 'Browser context' },
      { id: 'app', name: 'Your app' },
      { id: 'disk', name: 'Run folder' },
    ],
    steps: [
      { from: 'cli', to: 'context', text: 'opens a context at this width, starts a trace, adds the sign-in if there is one' },
      { from: 'cli', to: 'context', text: 'attaches the listeners: console, requests, responses' },
      { from: 'context', to: 'app', text: 'navigates and waits for load, up to 30 seconds, with one retry' },
      { from: 'cli', to: 'cli', text: 'checks where it landed. A login page or another origin is a finding, and no check runs' },
      { from: 'cli', to: 'context', text: 'waits for the network to go quiet (at most 10 seconds), lets the page settle for half a second, checks the landing again' },
      { from: 'cli', to: 'context', text: 'runs the code checks' },
      { from: 'cli', to: 'app', text: 'loads a page that took over 10 seconds once more. It fails only when both loads are over' },
      { from: 'context', to: 'cli', text: 'returns findings, links, screenshots and page text' },
      { from: 'cli', to: 'disk', text: 'writes the request log, screenshots and text, and the trace when a finding needs it' },
      { from: 'cli', to: 'context', text: 'closes the context' },
    ],
  } satisfies SequenceData,
  checksNote: 'Ten code checks run: `overflow`, `console`, `failed-requests`, `duplicate-requests`, `a11y`, `broken-links`, `vitals`, `perf`, `security` and `layout`. `vitals` only records numbers.',
} as const;

/* ---------------------------------------------------------------- 7. pass or fail */

export const verdict = {
  id: 'verdict',
  kicker: 'From findings to a verdict',
  title: { a: 'Rules decide, and you can read ', em: 'them', b: '.' } satisfies Head,
  body: 'No model has a say here. The same findings give the same exit code.',
  flow: {
    caption: 'From raw findings to the exit code',
    lanes: [
      [{ title: 'Raw findings', body: 'One for each check, page and width.' }],
      [{ title: 'Merged', via: 'same check, route and target', body: 'One finding that lists its widths.' }],
      [
        { title: 'Suppressed', via: 'you said so', body: 'With a reason. It does not fail the run.' },
        { title: 'Baseline', via: 'seen when you recorded it', body: 'Known. It does not fail the run. A page that will not load is never accepted this way.' },
        { title: 'New', via: 'everything else', body: 'May fail the run.' },
      ],
      [{ title: 'Does it fail the run?', via: 'only new findings', body: 'Yes, when its check gates and its spec is not a draft.' }],
    ],
  } satisfies FlowData,
  gates: 'Which findings gate: a page that does not load, or that is sent to another site or (when it is the start page or has a spec) to the login page; a flow that fails, overflow, console errors, failed requests and broken links (not an error thrown by another site\u2019s script, nor a missing favicon); accessibility only when you set `checks.a11y.gate` and axe says critical or serious; duplicate requests, a page load over 10 seconds twice, a request over 10 seconds and a budget you opted into, unless `--dev-server`; security and layout never.',
  exitsLabel: 'Exit codes',
  exits: [
    { code: '0', body: 'Pass.' },
    { code: '1', body: 'At least one finding fails the run.' },
    { code: '2', body: 'Usage, config or setup error, or a crash.' },
    { code: '3', body: 'Nothing failed, but the run did not finish: a page or a check was skipped, or a budget ran out.' },
  ],
} as const;

/* ---------------------------------------------------------------- 8. the model */

export const model = {
  id: 'model',
  kicker: 'Where a model is used',
  title: { a: 'No model decides pass or ', em: 'fail', b: '.' } satisfies Head,
  body: 'Two different models can be involved. What each one gets, and when:',
  uses: [
    { name: 'The CLI\u2019s own model', body: 'Only `run` and `plan`, and only with a key or a model on your machine. `run` uses it for flow steps that are not cached yet and for advisory judgments. It gets page text and, for drafts and judgments, a screenshot; setting the key is your yes, and there is no further question. `--no-model` turns it off. `crawl`, `baseline`, `review`, `analyze`, `compare` and `history` call no model.' },
    { name: 'Your coding agent\u2019s model', body: 'The agent always reads the findings: messages, selectors and request addresses. Screenshots and page text go to it for a review, and the skill asks first for any site that is not public and for every signed-in run.' },
  ],
  sequence: {
    caption: 'The consent step of a review by your coding agent',
    actors: [
      { id: 'person', name: 'You' },
      { id: 'agent', name: 'Coding agent' },
      { id: 'cli', name: 'CLI' },
      { id: 'report', name: 'Run folder' },
    ],
    steps: [
      { from: 'person', to: 'agent', text: 'QA my change' },
      { from: 'agent', to: 'cli', text: 'runs the specs or a crawl' },
      { from: 'cli', to: 'report', text: 'writes the run and its verdict' },
      { from: 'agent', to: 'person', text: 'asks once: may screenshots and page text go to my model? (a public https site with a person present gets no question)' },
      { from: 'person', to: 'agent', text: 'yes. No answer is a no' },
      { from: 'agent', to: 'cli', text: 'review: builds a pack from the files of the run, with one job for every two pages' },
      { from: 'agent', to: 'report', text: 'helper agents read the pictures and texts, and your agent joins their answers' },
      { from: 'agent', to: 'cli', text: 'review --ingest: the answers are checked, redacted and merged' },
      { from: 'cli', to: 'report', text: 'adds an "AI review (advisory)" section. The verdict does not change' },
    ],
  } satisfies SequenceData,
  noLabel: 'On a no, or with nobody to ask, the report records why there is no review',
  noLines: ['npx smokejumper review --not-run declined', 'npx smokejumper review --not-run unattended'],
} as const;

/* ---------------------------------------------------------------- 9. comparing */

export const comparing = {
  id: 'compare',
  kicker: 'Two runs side by side',
  title: { a: '"Fixed" means the later run ', em: 'looked', b: '.' } satisfies Head,
  body: 'A problem that is missing from the new report is not proof that it is gone. The run may not have gone there.',
  points: [
    { name: 'What a run records', body: 'The checks that ran and the rules that were off, the screen sizes, the pages that loaded, what did not finish or was cut short, the sign-in it used and its settings.' },
    { name: 'When it says fixed', body: 'Same check, same screen sizes, the same sign-in, the page loaded and nothing about it was cut. Otherwise the problem is listed as not checked or not compared.' },
    { name: 'How the earlier run is found', body: 'The newest earlier run of the same group (`--run-id`), else of the same command and address. `compare <run> --with <run>` sets any two runs side by side.' },
    { name: 'Limits of the search', body: 'At most 60 older run folders are opened, 20 matching runs kept and 60 MB of reports read. The Compare tab holds up to 10 earlier runs.' },
    { name: 'Limits of the answer', body: 'One run is one sample of speed. A trend needs 3 earlier runs. Across a minor version of the tool the terminal prints no `compare:` line. Results of the AI review are not compared.' },
  ],
  commandsLabel: 'From the terminal. None of these opens a browser or fails a build',
  lines: [
    'npx smokejumper compare',
    'npx smokejumper compare --with <run>',
    'npx smokejumper history',
    'npx smokejumper history --route /checkout',
    'npx smokejumper runs',
  ],
  slash: 'In Claude Code, `/smokejumper-compare` does the same job after `skills install`.',
} as const;

/* ---------------------------------------------------------------- 10. limits */

export const limits = {
  id: 'limits',
  kicker: 'What it does not do',
  title: { a: 'Know the ', em: 'edges', b: '.' } satisfies Head,
  items: [
    'Chromium only. No Firefox, no WebKit, no native apps.',
    'A crawl follows links. It does not click buttons, fill forms or open menus to find pages. A page that nothing links to needs a spec.',
    'It does not start, build or deploy your app.',
    'It checks what code can describe. Wrong wording or a confusing layout needs the AI review or a person.',
    'It is not a load test, and its security audits are not a penetration test.',
    'The signed-in safety list reads the path, not the button: a logout at `/session?end=1` is not caught.',
  ],
  refsLabel: 'Reference docs on GitHub',
  refs: [
    { file: 'quickstart.md', label: 'Quickstart' },
    { file: 'cli.md', label: 'Every command and flag' },
    { file: 'config.md', label: 'Configuration' },
    { file: 'checks.md', label: 'The checks' },
    { file: 'specs.md', label: 'Specs' },
    { file: 'review.md', label: 'The AI review' },
    { file: 'analyze.md', label: 'Analyze and comparing runs' },
    { file: 'architecture.md', label: 'Architecture' },
  ],
  refBase: 'https://github.com/abhijitbansal/smokejumper/blob/main/docs/',
} as const;

export const howFooter = `smokejumper ${HOW_PIN} \u00b7 Apache-2.0 \u00b7 This page loads nothing from outside its own files.`;

export const howSequences: readonly SequenceData[] = [command.sequence, crawl.sequence, page.sequence, model.sequence];
export const howFlows: readonly FlowData[] = [parts.architecture, parts.packages, verdict.flow];
export const howTrees: readonly TreeData[] = [files.project, files.home, files.skills];

/** Every shell command the page shows. scripts/check-commands.mjs checks each. */
export const howCommandLines: string[] = [
  ...needs.required.flatMap((n: Need) => n.lines ?? []),
  command.line,
  files.skillsLine,
  ...config.cards.flatMap((c: Need) => c.lines ?? []),
  ...model.noLines,
  ...comparing.lines,
];
