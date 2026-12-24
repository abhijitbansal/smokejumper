/**
 * Every word of the Try it page lives here (the rest of the site: content.ts). Facts come from README.md,
 * docs/quickstart.md, docs/cli.md and skills/smokejumper/SKILL.md and its references; scripts/check-commands.mjs
 * checks each command, each prompt and the version pin against them. Nothing here is invented.
 */

import type { Head } from './content';

export const REPO = 'https://github.com/abhijitbansal/smokejumper';

/** The CLI version the skill's SKILL.md pins. check-commands fails when SKILL.md says another one. */
export const PIN = '0.5.0';

/** The Playwright version the CLI depends on (docs/quickstart.md step 2). */
export const PLAYWRIGHT = '1.64.1';

/** The page link in the top bar of both pages. A real page, never a scroll target. */
export const tryNav = {
  label: 'Try it',
  href: './try.html',
  /** Where the try page sends the reader back to. */
  home: { label: 'Overview', href: './index.html' },
  sections: 'Sections of the site',
  /** The landmark around GitHub, Try it and the last button. */
  pages: 'Pages and links',
} as const;

export const tryMeta = {
  title: `Try smokejumper ${PIN} on your own app`,
  description:
    'A practical walk-through: install the smokejumper skill in your app repository, start the dev server, and ask your coding agent to QA it, with a slash command for each prompt. Commands to copy, prompts to try in order, how to compare two runs, what to check, and how to remove it.',
} as const;

export type Line = { text: string; kind?: 'run' | 'say' };

export const hero = {
  kicker: `Try it \u00b7 smokejumper ${PIN}`,
  title: { a: 'Try it on your own ', em: 'app', b: '.' } satisfies Head,
  sub: 'Install the skill in an app repository, start the dev server and ask your coding agent to QA it. Every step has the command to copy and what to check after it. To run only the code checks, with no agent and no AI, go to Option B.',
  chips: ['Node 22.18 or later (23.6 or later on the 23 line)', `CLI ${PIN}, pinned by the skill`, 'Chromium, about 300 MB'],
  versionNote: `The skill installs the CLI version its \`SKILL.md\` pins: \`smokejumper@${PIN}\`. If npm cannot find ${PIN}, the release is not out yet. Build a local copy as \`CONTRIBUTING.md\` describes (clone it outside your app) and install its tarball before step 4. Skip every \`npm i -D smokejumper@${PIN}\` line on this page: \`npx smokejumper --version\` prints ${PIN} for the local build too.`,
  versionLink: { label: 'Use a local build in your app', href: `${REPO}/blob/main/CONTRIBUTING.md#use-a-local-build-in-your-app` },
  stillLabel: 'A thermal map of an app: pages as plates, findings as hot spots.',
} as const;

export const toc = {
  label: 'On this page',
  items: [
    { id: 'steps', label: 'Four steps' },
    { id: 'prompts', label: 'Prompts' },
    { id: 'commands', label: 'Slash commands' },
    { id: 'cli-only', label: 'Option B: CLI only' },
    { id: 'fallback', label: 'If it fails' },
    { id: 'snags', label: 'Snags' },
    { id: 'remove', label: 'Remove it' },
    { id: 'feedback', label: 'Send findings' },
  ],
} as const;

/* ---------------------------------------------------------------- work laptop */

export const laptop = {
  id: 'laptop',
  kicker: 'Work laptop, read first',
  title: { a: 'What leaves your ', em: 'machine', b: '.' } satisfies Head,
  points: [
    {
      title: 'Code checks stay local',
      body: 'They run in Chromium on your machine, decide pass or fail, and need no model and no API key.',
    },
    {
      title: 'What goes to the model',
      body: 'After a run, the review sends page text and screenshots of up to 25 routes, and the start page, to the model your coding agent uses, and up to 3 pages of a route that stands for many. Drafting specs and judging spec rules send page text and screenshots too, and so does the pack that `analyze` writes when you ask for anomalies (request paths, page purposes and screenshots). Comparing two runs (`compare`, `history`) reads files on your disk and makes no model call.',
    },
    {
      title: 'The skill asks before it sends page content',
      body: 'It asks before it sends page text or screenshots from any site that is not public: localhost, a private address, a staging or preview site, a plain http address, and every run that signs in. No answer is a no. A public https site, with a person at the keyboard, gets no question. With nobody to ask, in CI or an unattended agent, it never reviews. Your agent always reads the findings of a run: messages, element selectors and request URLs. For a localhost app that text reaches the model your agent uses.',
    },
    {
      title: 'The install adds things',
      body: 'A dev dependency in `package.json` and a Chromium download of about 300 MB, which a company network may block. The skill asks once before it does either. The installer in step 2, `npx skills`, is a separate tool, not smokejumper: version 1.10.1 of it sends usage data unless `DISABLE_TELEMETRY=1` (or `DO_NOT_TRACK=1`) is set in front of the command.',
    },
    {
      title: 'The report names you, your files and your earlier runs',
      body: 'Run ids, the page title and the file name of the shareable report copy carry your user name, and with a config the report names the commit and the branch. \u201cHow this run was set up\u201d on the Overview names the config file, each setting, the flags, the names of the environment variables that changed the run, and up to 30 uncommitted files with their status. Values of headers, credentials and keys are never stored, but the file names are in `report.json`, `--json` and the shareable copy, not in `summary.md` or the pull request comment. The Compare tab names problems of your earlier runs of the same site, and the shareable copy carries it. Read the shareable copy before you send it: it holds the screenshots and request logs, so whoever gets it sees the screens of your app. Leave your name out with `SMOKEJUMPER_RUN_ID_HOST=0` in front of the command, or `runIdHost: false` in the config.',
    },
  ],
} as const;

/* ---------------------------------------------------------------- four steps */

export type Step = {
  title: string;
  body?: string;
  lines?: readonly Line[];
  note?: string;
  link?: { label: string; href: string };
};

export const steps = {
  id: 'steps',
  kicker: 'The route with an agent',
  title: { a: 'Four steps, then ', em: 'ask', b: '.' } satisfies Head,
  items: [
    {
      title: 'Open your app repository',
      body: 'Open a terminal in the folder that holds your app\u2019s `package.json`, and check the Node version.',
      lines: [{ text: 'node -v' }],
      note: 'It needs v22.18 or later (23.6 or later on the 23 line). On an older Node the CLI exits at once and says which version it found.',
    },
    {
      title: 'Install the skill',
      body: 'One command. Name the skill: without `--skill`, the command also installs `test-quality`, a skill for contributors to this repository.',
      lines: [{ text: 'npx skills add abhijitbansal/smokejumper --skill smokejumper -a claude-code -y' }],
      note: 'It writes the skill into `.claude/skills/smokejumper/` and records it in `skills-lock.json`. The skill holds no CLI and installs nothing else by itself.',
    },
    {
      title: 'Start the dev server',
      body: 'Use your app\u2019s own command, and leave it running in its own terminal.',
      lines: [{ text: 'npm run dev' }],
      note: 'Note the address it prints, and use it in the first prompt. The usual ports are 3000 for Next.js, 5173 for Vite and 4321 for Astro.',
    },
    {
      title: 'Ask Claude Code',
      body: 'Start Claude Code in the same repository and say the first prompt of the next section (each prompt also has a slash command, which needs one more command: see Slash commands). The first time, the skill asks once whether to install smokejumper as a dev dependency, pinned to the version above, and says that it also downloads Chromium. Say yes only if you want that. A fresh repository has no config. A crawl needs none. For anything else the skill offers `init`, which writes files into the repository, and runs it only after your yes.',
      link: { label: 'Go to the prompts', href: '#prompts' },
    },
  ] satisfies Step[],
} as const;

/* ---------------------------------------------------------------- prompts */

export type TryPrompt = {
  part: string;
  say: string;
  what: string;
  /**
   * What the skill routes this to: a file under skills/smokejumper and a phrase that must appear in it. The
   * words the user says must hold that phrase (check-commands.mjs fails otherwise, T27).
   */
  ground: { file: string; phrase: string };
  /** The Claude Code command that does the same job, after `skills install`. Absent when no command stands for it. */
  command?: string;
  check: readonly string[];
};

export const prompts = {
  id: 'prompts',
  kicker: 'Prompts to try',
  title: { a: 'Six prompts, in ', em: 'order', b: '.' } satisfies Head,
  lede: 'Each one uses a different part of the skill. Say them in this order. After each, check the list under it before you go on. The first works on any app that is running; the second needs a page you changed. Beside a prompt is the slash command that does the same job in Claude Code: it exists only after `npx smokejumper skills install` (see Slash commands).',
  checkLabel: 'Check after it',
  commandLabel: 'Or, in Claude Code after skills install',
  items: [
    {
      part: 'A first report on a fresh app',
      say: 'Test this page: crawl my running app at http://localhost:3000 and tell me what is broken',
      what: 'Use the address your dev server printed. The skill checks the CLI, asks before it installs anything, crawls from that address and reads `report.json`. A crawl needs no config and no spec. With no config it obeys the app\u2019s `robots.txt`.',
      ground: { file: 'SKILL.md', phrase: 'test this page' },
      command: '/smokejumper-crawl http://localhost:3000',
      check: [
        'On the first run it asked before it installed the package and Chromium. It needed no config: for a crawl it does not offer `init`.',
        'For a site that is not public, it asked before it sent page text or screenshots to the model. A public https site gets no question.',
        'The run ended with a verdict and the path of `report.html`. Open it with `npx smokejumper report`.',
        'The Must fix findings are real bugs, not noise.',
        '`git status` shows `.smokejumper/` unless `init` ran. If it does, add `**/.smokejumper/runs/` to `.gitignore` before you `git add`.',
      ],
    },
    {
      part: 'Test what you changed',
      say: 'QA my change',
      what: 'Change a page first: a heading or a style, in the working tree or on a branch. The skill picks the base, selects the specs your change touches, runs them on your dev server, reads `report.json` and fixes the findings that gate. With no spec yet, or no page changed, it says so and offers a crawl as in prompt 1.',
      ground: { file: 'SKILL.md', phrase: 'QA my change' },
      command: '/smokejumper-qa',
      check: [
        'With no config yet, it offered `init` first and ran it only after your yes.',
        'It named the specs it ran and the changed files that selected them, or said there was nothing to test and offered a crawl.',
        'It asked before it started the crawl. It did not start one on its own.',
        'The run ended with a verdict and the path of `report.html`.',
        'It stopped the dev server only if it had started it.',
      ],
    },
    {
      part: 'Review it like a manual tester',
      say: 'Review the site like a manual tester',
      what: 'Your agent\u2019s own model reads the screenshots for wording, layout that looks wrong and confusing UX. A second pass looks at the pictures alone. It then attaches what it found to the report.',
      ground: { file: 'SKILL.md', phrase: 'review the site like a manual tester' },
      command: '/smokejumper-ai-review',
      check: [
        '`report.html` has an \u201cAI review (advisory)\u201d section.',
        'It says which routes the review covered and which it left out.',
        'The findings point at real wording, layout or UX problems.',
        'The verdict did not change: a review never fails a run.',
        'The agent listed the spec files the review changed, each as an uncommitted change. Approved specs change only with your yes.',
      ],
    },
    {
      part: 'Draft specs',
      say: 'Write specs for every route of the app',
      what: 'The skill finds the routes, asks before it reads the pages, and drafts a spec for each route that has none.',
      ground: { file: 'SKILL.md', phrase: 'Specs for every route of the app' },
      command: '/smokejumper-specs',
      check: [
        'It asked before it sent page content to the model for drafting.',
        'The drafts are in `smokejumper/specs/` and say `status: draft`.',
        'A draft runs and reports but never fails the build. Only approved specs gate.',
        'The purpose lines describe your pages correctly.',
      ],
    },
    {
      part: 'Pages behind a login',
      say: 'Do a signed-in crawl of my running app at http://localhost:3000, using a test account',
      what: 'Use a test account that has no rights you would mind losing, never your own or an admin account. The skill saves a sign-in, crawls with it, and skips logout and delete paths and links whose query acts, such as add-to-cart. It follows every other link of your app with that session, so a link with any other side effect is followed too. There is no slash command of its own for this one.',
      ground: { file: 'SKILL.md', phrase: 'signed-in crawl' },
      check: [
        'It asked before it copied a sign-in from Chrome, named the sign-in, and recommended a test account.',
        'Chrome showed an Allow dialog. It needs remote debugging on: open `chrome://inspect/#remote-debugging` in Chrome 144 or later.',
        'The sign-in name is a key of `auth` in `smokejumper.config.yaml`.',
        'The agent never opened or printed a file in `.auth/`.',
        'The report lists the paths it did not request, such as `/users/sign_out`.',
        'The traces under `.smokejumper/runs/` hold the session cookie too. Never attach or send a `traces/` folder.',
      ],
    },
    {
      part: 'Compare with the last run',
      say: 'What got slower since the last run?',
      what: 'Say prompt 1 a second time first, so that there are two runs of the same kind: a comparison needs an earlier run of the same group, or of the same command and address. The skill then runs `smokejumper compare`, which reads the two runs from your disk and says what is new, fixed, still there, slower and faster. It makes no model call, so it has no question about sending data. If you also ask for anomalies, it builds a pack that goes to the model, and asks first.',
      ground: { file: 'SKILL.md', phrase: 'what got slower since the last run' },
      command: '/smokejumper-compare',
      check: [
        'There were two runs of the same kind. With no earlier run, `compare` says so and exits 2.',
        'It reported what is new, fixed, still there, slower and faster, in the words of the command.',
        'A problem it calls fixed is one the later run looked for. One listed as \u201cnot checked in this run\u201d or \u201cnot compared\u201d was not called fixed.',
        'It said that one comparison is one sample of a page\u2019s speed, so a small change is no news.',
        'No page text or screenshot went to a model, and the verdict of the run did not change: a comparison never fails a run.',
      ],
    },
  ] satisfies TryPrompt[],
} as const;

/* ---------------------------------------------------------------- slash commands */

/**
 * The six commands of Claude Code (commands/ at the root of the repository). Each job line and each way of
 * installing comes from `slash` in content.ts, which TryApp reads, so the two pages cannot disagree.
 */
export const commands = {
  id: 'commands',
  kicker: 'Slash commands, new in 0.4.0',
  title: { a: 'The same jobs, ', em: 'typed', b: ' short.' } satisfies Head,
  body: 'In Claude Code, six commands stand for the jobs above. Typing one is a yes to that job and to nothing else: the skill still asks every question it asks. The route in Four steps, `npx skills add`, gives no command names. Write them into the project with one more command.',
  steps: [
    {
      label: '1. Write the commands into the project',
      lines: [{ text: 'npx smokejumper skills install' }],
      note: 'Run it after the skill has installed the package (step 4 does that, after your yes). It writes `.claude/commands/smokejumper-setup.md`, `-qa`, `-crawl`, `-ai-review`, `-compare` and `-specs`, and one marker of its own, `.claude/commands/.smokejumper.json`. It also copies the skill into `.agents/skills/smokejumper`, and says `unchanged` for a copy in `.claude/skills` that already holds the same files. A command file you edited is never overwritten. `--agent agents` writes no commands.',
    },
  ] satisfies Labelled[],
  listLabel: 'The six commands, and the prompt each stands for',
  noPrompt: 'No prompt above: it sets the project up and runs no test.',
  forPrompt: (n: number) => `Same job as prompt ${n}.`,
  tableLabel: 'Which install gives which names',
} as const;

/* ---------------------------------------------------------------- option B */

export type Labelled = { label: string; body?: string; lines: readonly Line[]; note?: string; link?: { label: string; href: string } };

export const cliOnly = {
  id: 'cli-only',
  kicker: 'Option B',
  title: { a: 'The CLI only, no agent, no ', em: 'AI', b: '.' } satisfies Head,
  body: 'Skip the skill and the agent. The CLI opens each page in headless Chromium at 375, 768, 1536 and 1728 px wide and runs the code checks. `crawl` never calls a model. `run` calls one only if you configure one (`SMOKEJUMPER_API_KEY`, or a `model` entry in the config); `--no-model` turns it off. The dev server must be running.',
  steps: [
    {
      label: '1. Install the package and Chromium',
      lines: [{ text: `npm i -D smokejumper@${PIN}` }, { text: `npx playwright@${PLAYWRIGHT} install chromium` }],
      note: `The browser line names Playwright ${PLAYWRIGHT}, the version the CLI depends on. With pnpm or Yarn, a bare \`npx playwright\` can find another version.`,
    },
    {
      label: '2. Crawl, with no setup',
      lines: [{ text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 20' }],
      note: 'Use the address your dev server printed. It follows links of the same origin from the address you give and never clicks or submits. With no config it obeys the app\u2019s `robots.txt`; `--ignore-robots` checks those pages too. Add `--dev-server` against a development server. Exit code 0 means pass and 1 means a finding that gates. 2 is a setup error and 3 a run that did not finish. It writes `.smokejumper/`, with screenshots, page text and traces: run `init` first, or add `**/.smokejumper/runs/` to `.gitignore`, before you `git add`.',
    },
    {
      label: '3. Open the report',
      lines: [{ text: 'npx smokejumper report' }],
      note: 'On the Overview, find \u201cHow this run was set up\u201d and open its settings.',
    },
    {
      label: '4. Crawl again, then compare the two runs',
      lines: [
        { text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 20' },
        { text: 'npx smokejumper compare' },
        { text: 'npx smokejumper history' },
      ],
      note: 'Fix one finding, or change nothing, and crawl the same address again: a comparison needs an earlier run of the same kind. The second crawl already prints one `compare:` line. `compare` sets the latest run against the one before it, prints what is new, fixed, still there, slower and faster, and draws `report.html` again with that comparison first; `npx smokejumper report` opens it, and its Compare tab holds the comparison. A problem is called fixed only when the second run looked for it. With no earlier run, `compare` exits 2. `history` lists the runs over time, and `history --route <path>` follows one page. Neither opens a browser, calls a model or fails a build. `compare --with <run>` names any other run, and `npx smokejumper runs` lists them.',
    },
    {
      label: 'Later: write the config and a specs folder',
      lines: [{ text: 'npx smokejumper init' }],
      note: 'It writes `smokejumper.config.yaml` with every setting at its default, commented out and explained, `smokejumper/specs/` with a `specs.yaml` and no spec, `smokejumper/auth.setup.ts` (or `.mts`), and a `# smokejumper` block in `.gitignore`. Add one spec per route, then run the specs with no model.',
      link: { label: 'What the config can hold', href: './how.html#config' },
    },
    {
      label: 'Once a spec exists',
      lines: [{ text: 'npx smokejumper run --no-model --dev-server' }],
    },
  ] satisfies Labelled[],
} as const;

/* ---------------------------------------------------------------- if the skill route fails */

export const fallback = {
  id: 'fallback',
  kicker: 'If the skill route fails',
  title: { a: 'Install the package ', em: 'first', b: '.' } satisfies Head,
  body: 'Install the package and the browser, then copy in the skill the package carries.',
  lines: [
    { text: `npm i -D smokejumper@${PIN}` },
    { text: `npx playwright@${PLAYWRIGHT} install chromium` },
    { text: 'npx smokejumper skills install' },
  ] satisfies Line[],
  note: '`skills install` copies the skill into `.claude/skills` and `.agents/skills` at your repository root, and the six slash commands into `.claude/commands`. It never overwrites a file you edited. With a local build, skip the first line and install the tarball instead.',
} as const;

/* ---------------------------------------------------------------- snags */

export type Snag = {
  title: string;
  body: string;
  lines?: readonly Line[];
  after?: string;
  afterLines?: readonly Line[];
  last?: string;
  lastLines?: readonly Line[];
};

export const snags = {
  id: 'snags',
  kicker: 'Common snags',
  title: { a: 'When it ', em: 'stalls', b: '.' } satisfies Head,
  items: [
    {
      title: 'Old Node',
      body: 'The CLI exits with code 2 at once and prints the version it found. Upgrade to 22.18 or later (23.6 or later on the 23 line: 23.0 to 23.5 are refused).',
    },
    {
      title: 'pnpm, Yarn or your own Playwright',
      body: `The skill installs the package with the package manager your lockfile names, and falls back to npm when that one is not on your computer. The CLI depends on Playwright ${PLAYWRIGHT}, and the install lines on this page name that version. A bare \`npx playwright install chromium\` can find another one with pnpm, Yarn or a Playwright of your own, and download a browser the CLI does not expect. If \`npx playwright --version\` prints another version, run the pinned line:`,
      lines: [{ text: `npx playwright@${PLAYWRIGHT} install chromium` }],
    },
    {
      title: 'Pages behind a sign-in',
      body: 'When a run says \u201cPage was redirected to the login page\u201d, the skill offers `auth from-chrome`. The name (`user` here) must be a key of `auth` in `smokejumper.config.yaml`: `init` writes that entry, and you delete its `setup` line before you copy a sign-in. The command saves your Chrome session in `.auth/user.json`. `init` adds `.auth/` to `.gitignore`: if you have not run `init`, add it yourself, before the copy.',
      lines: [{ text: 'npx smokejumper auth from-chrome user' }],
      after: 'If Chrome leaves no `DevToolsActivePort` file, the command stops and names `--default-port`. Add it only after your yes, and only if a browser you started with `--remote-debugging-port=9222` is the one you mean: such a browser may hand over the sign-in with no Allow dialog.',
      afterLines: [{ text: 'npx smokejumper auth from-chrome user --default-port' }],
      last: 'When the copy fails for the site, `auth login` opens a window where you sign in by hand.',
      lastLines: [{ text: 'npx smokejumper auth login user' }],
    },
    {
      title: 'More than 50 pages',
      body: 'A crawl stops at 50 pages and says how many more it found. Raise the limit, up to 1000, with the address your dev server printed. For a signed-in crawl the skill asks first.',
      lines: [{ text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 100' }],
    },
  ] satisfies Snag[],
} as const;

/* ---------------------------------------------------------------- remove it */

export const remove = {
  id: 'remove',
  kicker: 'Remove it afterwards',
  title: { a: 'Leave the repo ', em: 'clean', b: '.' } satisfies Head,
  body: 'Do the steps in this order: the saved sign-ins first, the `.gitignore` lines last. No step removes a folder or a file you may have had before smokejumper: step 2 shows what your repository holds and what `skills install` wrote, and steps 3 and 5 name each path and what it holds. The CLI is still installed until step 4, so use it before then.',
  steps: [
    {
      label: '1. Delete the saved sign-ins',
      body: 'If you ran `auth from-chrome` or `auth login`, a live session sits in the file named by `storageState` of each entry of `auth` in `smokejumper.config.yaml`, by default `.auth/<name>.json`. Delete each of those files, and any `.tmp` file beside it (a killed copy can leave `user.json.<id>.tmp`). Look in the folder first: other tools, such as Playwright setups, use `.auth/` too. Turn remote debugging off again in Chrome after the copy.',
      lines: [{ text: 'ls .auth' }, { text: 'rm .auth/user.json' }],
      note: 'Replace `user` with each sign-in name you saved, and with the path from `storageState` if you changed it.',
    },
    {
      label: '2. Check what git and the disk hold',
      lines: [
        { text: 'git ls-files smokejumper .smokejumper smokejumper.config.yaml .claude/commands' },
        { text: 'ls smokejumper' },
        { text: 'ls .smokejumper' },
        { text: 'npx smokejumper skills status' },
      ],
      note: 'If the first command prints anything, your team committed those files: leave them in place, and steps 3 and 5 say what to do instead. A file it prints under `.claude/commands` that is not `smokejumper-<name>.md` or `.smokejumper.json` is yours. `ls smokejumper` shows the specs folder: copy any spec you want to keep first. `skills status` is the last use of the CLI: it counts the slash commands that are `current` or `missing` and names each one that is `modified`. Git cannot bring back a file that was never committed or is ignored.',
    },
    {
      label: '3. Remove the slash commands',
      body: 'Only if you ran `skills install`: `npx skills add` writes no commands. `skills status` counts the commands that are `current` and does not name them, so run every line below except the one for a command it names as `modified`, which holds your edit, and any path that git printed in step 2. A line for a `missing` file only says that it is not there.',
      lines: [
        { text: 'rm .claude/commands/smokejumper-setup.md' },
        { text: 'rm .claude/commands/smokejumper-qa.md' },
        { text: 'rm .claude/commands/smokejumper-crawl.md' },
        { text: 'rm .claude/commands/smokejumper-ai-review.md' },
        { text: 'rm .claude/commands/smokejumper-compare.md' },
        { text: 'rm .claude/commands/smokejumper-specs.md' },
        { text: 'rm .claude/commands/.smokejumper.json' },
        { text: 'rmdir .claude/commands' },
      ],
      note: 'Each line names one file. None matches a name of your own. `.smokejumper.json` is the marker that `skills install` keeps there. `rmdir` removes the folder only when it is empty: it fails, and that is the right result, when you have commands of your own in it.',
    },
    {
      label: '4. Remove the skill and the package',
      lines: [{ text: 'npx skills remove --skill smokejumper -a claude-code -y' }, { text: 'npm rm smokejumper' }],
      note: 'The first removes the skill and empties its entry in `skills-lock.json`; the file stays, so delete it if you had none before. If you used the fallback or ran `skills install`, `.agents/skills/smokejumper` is there too: delete it, and delete `.claude/skills/smokejumper` if the first command left it. With pnpm or Yarn, use `pnpm remove smokejumper` or `yarn remove smokejumper`.',
    },
    {
      label: '5. Remove what smokejumper made',
      lines: [{ text: 'rm -r .smokejumper' }, { text: 'rm smokejumper.config.yaml' }, { text: 'rm -r smokejumper' }],
      body: 'Skip a line when git printed that path, or anything under it, in step 2, or when it was there before smokejumper. If git printed anything under `.smokejumper/`, run `rm -r .smokejumper/runs` in place of the first line: the runs hold your session cookie. If you set `runsDir` in the config, they are in that folder. `smokejumper/` may hold specs you wrote.',
      note: '`.smokejumper/` holds the runs: reports, screenshots, page text and traces, and the traces hold the session cookie. `smokejumper.config.yaml` is the config. `smokejumper/` holds `init`\u2019s `specs.yaml`, its sign-in script, and every spec you or the agent added.',
    },
    {
      label: '6. Edit .gitignore last, by hand',
      lines: [],
      note: 'Do this only when `.smokejumper/runs/` is gone and `.auth/` holds no saved sign-in: the lines below keep session cookies out of git. Open `.gitignore` and delete the block `init` added, or the line you added yourself: `# smokejumper`, `**/.smokejumper/runs/` and `.auth/`. Keep a line that was there before smokejumper. If `init` created the file and it holds nothing else, delete the file. Edit it by hand: restoring it with git also drops your other unsaved edits, fails when `init` created the file, and does nothing once the change is committed.',
    },
  ] satisfies Labelled[],
  after: {
    title: 'What stays',
    body: 'Chromium stays in Playwright\u2019s shared cache, and other projects may use it: leave it unless you know none does. Run logs sit in `~/.smokejumper/logs`. They hold no cookies or headers, and their names carry your user name. Delete that folder too if you like.',
  },
} as const;

/* ---------------------------------------------------------------- feedback */

export const feedback = {
  id: 'feedback',
  kicker: 'Send findings back',
  title: { a: 'Tell us what ', em: 'broke', b: '.' } satisfies Head,
  body: 'Note anything that broke, any false positive, and any place where the agent asked something unclear. Open an issue.',
  link: { label: 'Open an issue on GitHub', href: `${REPO}/issues` },
  privacy: 'Leave out page content, screenshots and URLs from a private app when you file a public issue. Never attach `traces/`: a trace holds the session cookie. Run ids and the shareable report name carry your user name.',
} as const;

export const tryFooter = `smokejumper ${PIN} \u00b7 Apache-2.0 \u00b7 This page loads nothing from outside its own files.`;

/** Every shell command the page shows. scripts/check-commands.mjs checks each against the docs and the skill. */
export const tryCommandLines: string[] = [
  ...steps.items.flatMap((s: Step) => (s.lines ?? []).map((l) => l.text)),
  ...commands.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...cliOnly.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...fallback.lines.map((l) => l.text),
  ...snags.items.flatMap((s: Snag) => [s.lines, s.afterLines, s.lastLines].flatMap((ls) => (ls ?? []).map((l) => l.text))),
  ...remove.steps.flatMap((s) => s.lines.map((l) => l.text)),
];

/** Every slash command the page shows beside a prompt. check-commands.mjs checks each against commands/. */
export const trySlashLines: string[] = prompts.items.flatMap((p) => ('command' in p && p.command ? [p.command] : []));

/** Every prompt the page tells a user to say, with the place in the skill that routes it. */
export const tryPrompts: readonly { say: string; ground: { file: string; phrase: string } }[] = prompts.items.map((p) => ({
  say: p.say,
  ground: p.ground,
}));
