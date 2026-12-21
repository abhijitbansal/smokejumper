/**
 * Every word of the Try it page lives here (the rest of the site: content.ts). Facts come from README.md,
 * docs/quickstart.md, docs/cli.md and skills/smokejumper/SKILL.md and its references; scripts/check-commands.mjs
 * checks each command, each prompt and the version pin against them. Nothing here is invented.
 */

import type { Head } from './content';

export const REPO = 'https://github.com/abhijitbansal/smokejumper';

/** The CLI version the skill's SKILL.md pins. check-commands fails when SKILL.md says another one. */
export const PIN = '0.3.0';

/** The Playwright version the CLI depends on (docs/quickstart.md step 2). */
export const PLAYWRIGHT = '1.64.1';

/** The page link in the top bar of both pages. A real page, never a scroll target. */
export const tryNav = {
  label: 'Try it',
  href: './try.html',
  /** Where the try page sends the reader back to. */
  home: { label: 'Overview', href: './index.html' },
  sections: 'Sections of the site',
} as const;

export const tryMeta = {
  title: `Try smokejumper ${PIN} on your own app`,
  description:
    'A practical walk-through: install the smokejumper skill in your app repository, start the dev server, and ask your coding agent to QA it. Commands to copy, prompts to try in order, what to check, and how to remove it.',
} as const;

export type Line = { text: string; kind?: 'run' | 'say' };

export const hero = {
  kicker: `Try it \u00b7 smokejumper ${PIN}`,
  title: { a: 'Try it on your own ', em: 'app', b: '.' } satisfies Head,
  sub: 'Install the skill in an app repository, start the dev server and ask your coding agent to QA it. Every step has the command to copy and what to check after it. To run only the code checks, with no agent and no AI, go to Option B.',
  chips: ['Node 22.18 or later', `CLI ${PIN}, pinned by the skill`, 'Chromium, about 200 MB'],
  versionNote: `The skill installs the CLI version its \`SKILL.md\` pins: \`smokejumper@${PIN}\`. If npm cannot find ${PIN}, the release is not out yet: build a local copy as \`CONTRIBUTING.md\` describes.`,
  versionLink: { label: 'Use a local build in your app', href: `${REPO}/blob/main/CONTRIBUTING.md#use-a-local-build-in-your-app` },
  stillLabel: 'A thermal map of an app: pages as plates, findings as hot spots.',
} as const;

export const toc = {
  label: 'On this page',
  items: [
    { id: 'steps', label: 'Four steps' },
    { id: 'prompts', label: 'Prompts' },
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
      body: 'After a run, the review sends page text and screenshots of up to 25 routes to the model your coding agent uses, and up to 3 pages of a route that stands for many. Drafting specs and judging spec rules send page text and screenshots too.',
    },
    {
      title: 'The skill asks first',
      body: 'For any site that is not public it asks before it sends anything: localhost, a private address, a staging or preview site, a plain http address, and every run that signs in. No answer is a no. With nobody to ask, in CI or an unattended agent, it never reviews.',
    },
    {
      title: 'The install adds things',
      body: 'A dev dependency in `package.json` and a Chromium download of about 200 MB, which a company network may block. The skill asks once before it does either.',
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
      note: 'Note the address it prints. The usual ports are 3000 for Next.js, 5173 for Vite and 4321 for Astro.',
    },
    {
      title: 'Ask Claude Code',
      body: 'Start Claude Code in the same repository and say the first prompt of the next section. The first time, the skill asks once whether to install smokejumper as a dev dependency, pinned to the version above, and says that it also downloads Chromium. Say yes only if you want that.',
      link: { label: 'Go to the prompts', href: '#prompts' },
    },
  ] satisfies Step[],
} as const;

/* ---------------------------------------------------------------- prompts */

export type TryPrompt = {
  part: string;
  say: string;
  what: string;
  /** What the skill routes this to: a file under skills/smokejumper and a phrase that must appear in it. */
  ground: { file: string; phrase: string };
  check: readonly string[];
};

export const prompts = {
  id: 'prompts',
  kicker: 'Prompts to try',
  title: { a: 'Five prompts, in ', em: 'order', b: '.' } satisfies Head,
  lede: 'Each one uses a different part of the skill. Say them in this order. After each, check the list under it before you go on.',
  checkLabel: 'Check after it',
  items: [
    {
      part: 'Test what you changed',
      say: 'QA my change',
      what: 'The skill runs the code checks on your dev server, reads `report.json` and fixes the findings that gate.',
      ground: { file: 'SKILL.md', phrase: 'QA my change' },
      check: [
        'On the first run it asked before it installed the package and Chromium.',
        'For a site that is not public, it asked before it sent page content to the model.',
        'The run ended with a verdict and the path of `report.html`. Open it with `npx smokejumper report`.',
        'The Must fix findings are real bugs, not noise.',
      ],
    },
    {
      part: 'Review it like a manual tester',
      say: 'Review the site like a manual tester',
      what: 'Your agent\u2019s own model reads the screenshots for wording, layout that looks wrong and confusing UX, then attaches what it found to the report.',
      ground: { file: 'SKILL.md', phrase: 'review the site like a manual tester' },
      check: [
        '`report.html` has an \u201cAI review (advisory)\u201d section.',
        'It says which routes the review covered and which it left out.',
        'The findings point at real wording, layout or UX problems.',
        'The verdict did not change: a review never fails a run.',
        '`git status` lists any spec files the review changed. Approved specs change only with your yes.',
      ],
    },
    {
      part: 'Draft specs',
      say: 'Write specs for every route of my app',
      what: 'The skill finds the routes, asks before it reads the pages, and drafts a spec for each route that has none.',
      ground: { file: 'SKILL.md', phrase: 'Specs for every route of the app' },
      check: [
        'It asked before it sent page content to the model for drafting.',
        'The drafts are in `smokejumper/specs/` and say `status: draft`.',
        'A draft runs and reports but never fails the build. Only approved specs gate.',
        'The purpose lines describe your pages correctly.',
      ],
    },
    {
      part: 'Pages behind a login',
      say: 'Check the pages behind my login, using a test account',
      what: 'The skill saves a sign-in, crawls with it and never requests a logout or delete path.',
      ground: { file: 'SKILL.md', phrase: 'auth from-chrome' },
      check: [
        'It asked before it copied a sign-in from Chrome, named the sign-in, and suggested a test account.',
        'Chrome showed an Allow dialog. It needs remote debugging on: open `chrome://inspect/#remote-debugging` in Chrome 144 or later.',
        'The sign-in name is a key of `auth` in `smokejumper.config.ts`.',
        'The agent never opened or printed a file in `.auth/`.',
        'The report lists the paths it did not request, such as `/users/sign_out`.',
      ],
    },
    {
      part: 'Compare with the last run',
      say: 'Compare this run with the last one: what got slower?',
      what: 'The skill counts requests, transfer and timings in code, compares them with the previous run and asks your model to explain the flags.',
      ground: { file: 'SKILL.md', phrase: 'what got slower since the last run' },
      check: [
        'There was an earlier run to compare with. Without one, nothing is compared.',
        'The numbers came before any question about sending data to the model.',
        'Every anomaly it names cites a flag or a file of the pack.',
        'It called the anomalies advisory. Nothing here fails a run.',
      ],
    },
  ] satisfies TryPrompt[],
} as const;

/* ---------------------------------------------------------------- option B */

export type Labelled = { label: string; lines: readonly Line[]; note?: string };

export const cliOnly = {
  id: 'cli-only',
  kicker: 'Option B',
  title: { a: 'The CLI only, no agent, no ', em: 'AI', b: '.' } satisfies Head,
  body: 'Skip the skill and the agent. The CLI opens each page in headless Chromium at 375, 768 and 1440 px and runs the code checks. It calls no model: it uses one only if you set `SMOKEJUMPER_API_KEY`. The dev server must be running.',
  steps: [
    {
      label: '1. Install the package and Chromium',
      lines: [{ text: `npm i -D smokejumper@${PIN}` }, { text: 'npx playwright install chromium' }],
    },
    {
      label: '2. Crawl, with no setup',
      lines: [{ text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 20' }],
      note: 'It follows links of the same origin from the address you give and never clicks or submits. Add `--dev-server` against a development server.',
    },
    {
      label: '3. Open the report',
      lines: [{ text: 'npx smokejumper report' }],
      note: 'Exit code 0 means pass and 1 means a finding that gates. 2 is a setup error and 3 a run that did not finish.',
    },
    {
      label: 'Later: write the config and a specs folder',
      lines: [{ text: 'npx smokejumper init' }],
      note: 'It writes `smokejumper.config.ts` and `smokejumper/specs/`, and writes no spec. Add one per route, then run the specs with no model.',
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
    { text: 'npx playwright install chromium' },
    { text: 'npx smokejumper skills install' },
  ] satisfies Line[],
  note: '`skills install` copies the skill into `.claude/skills` and `.agents/skills` at your repository root. It never overwrites a file you edited.',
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
      body: 'The CLI exits with code 2 at once and prints the version it found. Upgrade to 22.18 or later.',
    },
    {
      title: 'pnpm, Yarn or your own Playwright',
      body: `The CLI depends on Playwright ${PLAYWRIGHT}. If \`npx playwright --version\` prints another version, install the browser it expects:`,
      lines: [{ text: `npx playwright@${PLAYWRIGHT} install chromium` }],
    },
    {
      title: 'Pages behind a sign-in',
      body: 'When a run says \u201cPage was redirected to the login page\u201d, the skill offers `auth from-chrome`. The name (`user` here) must be a key of `auth` in `smokejumper.config.ts`: `init` writes that entry, and you delete its `setup` line before you copy a sign-in. The command saves your Chrome session in `.auth/user.json`. `init` adds `.auth/` to `.gitignore`: if you have not run `init`, add it yourself.',
      lines: [{ text: 'npx smokejumper auth from-chrome user' }],
      after: 'If Chrome leaves no `DevToolsActivePort` file, the command stops and names `--default-port`. Add it only after your yes, and only if a browser you started with `--remote-debugging-port=9222` is the one you mean: such a browser may hand over the sign-in with no Allow dialog.',
      afterLines: [{ text: 'npx smokejumper auth from-chrome user --default-port' }],
      last: 'When the copy fails for the site, `auth login` opens a window where you sign in by hand.',
      lastLines: [{ text: 'npx smokejumper auth login user' }],
    },
    {
      title: 'More than 50 pages',
      body: 'A crawl stops at 50 pages and says how many more it found. Raise the limit, up to 1000. For a signed-in crawl the skill asks first.',
      lines: [{ text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 100' }],
    },
  ] satisfies Snag[],
} as const;

/* ---------------------------------------------------------------- remove it */

export const remove = {
  id: 'remove',
  kicker: 'Remove it afterwards',
  title: { a: 'Leave the repo ', em: 'clean', b: '.' } satisfies Head,
  body: 'Run `git status` first, in case you already had files with these names.',
  steps: [
    {
      label: '1. Remove the skill',
      lines: [{ text: 'npx skills remove --skill smokejumper -a claude-code -y' }],
      note: 'It removes the skill and empties its entry in `skills-lock.json`. The file stays: delete it if you had none before. If you used the fallback, delete `.claude/skills/smokejumper` and `.agents/skills/smokejumper` instead.',
    },
    {
      label: '2. Remove the package',
      lines: [{ text: 'npm rm smokejumper' }],
      note: 'With pnpm or Yarn, use `pnpm remove smokejumper` or `yarn remove smokejumper`.',
    },
    {
      label: '3. Remove what init and the runs wrote',
      lines: [{ text: 'rm -rf smokejumper .smokejumper smokejumper.config.ts smokejumper.config.mts' }, { text: 'git checkout -- .gitignore' }],
      note: '`smokejumper/` holds your specs: copy any you want to keep first. `git checkout -- .gitignore` undoes the lines `init` added, and drops any other unsaved change to that file.',
    },
  ] satisfies Labelled[],
  auth: {
    title: 'Delete the saved sign-ins',
    body: 'If you ran `auth from-chrome` or `auth login`, your session sits in `.auth/`, one file per sign-in, such as `.auth/user.json`. Delete those files. Look in the folder first: other tools, such as Playwright setups, use `.auth/` too. Turn remote debugging off again in Chrome after the copy.',
    lines: [{ text: 'ls .auth' }],
    logs: 'Run logs sit in `~/.smokejumper/logs`. They hold no cookies or headers. Delete that folder too if you like.',
  },
} as const;

/* ---------------------------------------------------------------- feedback */

export const feedback = {
  id: 'feedback',
  kicker: 'Send findings back',
  title: { a: 'Tell us what ', em: 'broke', b: '.' } satisfies Head,
  body: 'Note anything that broke, any false positive, and any place where the agent asked something unclear. Open an issue.',
  link: { label: 'Open an issue on GitHub', href: `${REPO}/issues` },
  privacy: 'Leave out page content, screenshots and URLs from a private app when you file a public issue.',
} as const;

export const tryFooter = `smokejumper ${PIN} \u00b7 Apache-2.0 \u00b7 This page loads nothing from outside its own files.`;

/** Every shell command the page shows. scripts/check-commands.mjs checks each against the docs and the skill. */
export const tryCommandLines: string[] = [
  ...steps.items.flatMap((s: Step) => (s.lines ?? []).map((l) => l.text)),
  ...cliOnly.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...fallback.lines.map((l) => l.text),
  ...snags.items.flatMap((s: Snag) => [s.lines, s.afterLines, s.lastLines].flatMap((ls) => (ls ?? []).map((l) => l.text))),
  ...remove.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...remove.auth.lines.map((l) => l.text),
];

/** Every prompt the page tells a user to say, with the place in the skill that routes it. */
export const tryPrompts: readonly { say: string; ground: { file: string; phrase: string } }[] = prompts.items.map((p) => ({
  say: p.say,
  ground: p.ground,
}));
