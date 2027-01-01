/**
 * Every word of the Try it page lives here (the rest of the site: content.ts). It is a start, not a manual: detail goes to docs/, and
 * check-build.mjs fails above its word limit. Facts come from README.md,
 * docs/quickstart.md, docs/cli.md and skills/smokejumper/SKILL.md and its references; scripts/check-commands.mjs
 * checks each command, each prompt and the version pin against them. Nothing here is invented.
 */

import type { Head } from './content';

export const REPO = 'https://github.com/abhijitbansal/smokejumper';

/** The CLI version the skill's SKILL.md pins. check-commands fails when SKILL.md says another one. */
export const PIN = '0.10.0';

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
  description: 'Install the smokejumper skill in your app repository, start the dev server and ask your coding agent to QA it. Three steps, six prompts to copy, and the CLI on its own.',
} as const;

export type Line = { text: string; kind?: 'run' | 'say' };

export const hero = {
  kicker: `Try it \u00b7 smokejumper ${PIN}`,
  title: { a: 'Try it on your own ', em: 'app', b: '.' } satisfies Head,
  sub: 'Three steps, then ask your coding agent. No agent? Use the CLI on its own.',
  chips: ['Node 22.18 or later', 'Chromium, about 300 MB', 'No API key'],
} as const;

/* ---------------------------------------------------------------- three steps */

export type Step = { title: string; body?: string; lines?: readonly Line[] };

export const steps = {
  id: 'steps',
  kicker: 'With your coding agent',
  title: { a: 'Three steps, then ', em: 'ask', b: '.' } satisfies Head,
  items: [
    {
      title: 'Install the skill',
      body: 'In the folder of your app:',
      lines: [{ text: 'npx skills add abhijitbansal/smokejumper --skill smokejumper -a claude-code -y' }],
    },
    {
      title: 'Start your app',
      body: 'Use your own command, and note the address it prints.',
      lines: [{ text: 'npm run dev' }],
    },
    {
      title: 'Ask Claude Code',
      body: 'Say the first prompt below. The first time, the skill asks before it installs the package and Chromium.',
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
};

export const prompts = {
  id: 'prompts',
  kicker: 'Prompts to try',
  title: { a: 'Six things to ', em: 'ask', b: '.' } satisfies Head,
  lede: 'Start with the first one. The slash commands do the same jobs, after `npx smokejumper skills install`.',
  items: [
    {
      part: 'Get a first report',
      say: 'Test this page: crawl my running app at http://localhost:3000 and tell me what is broken',
      what: 'Opens your pages at phone, tablet and laptop sizes and writes a report. Needs no setup.',
      ground: { file: 'SKILL.md', phrase: 'test this page' },
      command: '/smokejumper-crawl http://localhost:3000',
    },
    {
      part: 'Test what you changed',
      say: 'QA my change',
      what: 'Runs the specs your change touches and fixes what fails.',
      ground: { file: 'SKILL.md', phrase: 'QA my change' },
      command: '/smokejumper-qa',
    },
    {
      part: 'Review it like a person',
      say: 'Review the site like a manual tester',
      what: 'Your agent looks at the screenshots for wording, layout and confusing pages. Advice only: it never fails a run.',
      ground: { file: 'SKILL.md', phrase: 'review the site like a manual tester' },
      command: '/smokejumper-ai-review',
    },
    {
      part: 'Draft specs',
      say: 'Write specs for every route of the app',
      what: 'Drafts one short spec per page. A draft never fails a build until you approve it.',
      ground: { file: 'SKILL.md', phrase: 'Specs for every route of the app' },
      command: '/smokejumper-specs',
    },
    {
      part: 'Go behind the login',
      say: 'Do a signed-in crawl of my running app at http://localhost:3000, using a test account',
      what: 'Use a test account, never your own: every link is followed except logout, delete and links that act.',
      ground: { file: 'SKILL.md', phrase: 'signed-in crawl' },
    },
    {
      part: 'Compare two runs',
      say: 'What got slower since the last run?',
      what: 'Run the first prompt twice, then ask. It says what is new, fixed, slower and faster.',
      ground: { file: 'SKILL.md', phrase: 'what got slower since the last run' },
      command: '/smokejumper-compare',
    },
  ] satisfies TryPrompt[],
} as const;

/* ---------------------------------------------------------------- privacy */

export const privacy = {
  id: 'privacy',
  kicker: 'Privacy',
  title: { a: 'What leaves your ', em: 'machine', b: '.' } satisfies Head,
  points: [
    { title: 'The checks: nothing', body: 'They run in a browser on your computer and decide pass or fail without a model.' },
    {
      title: 'Your agent: what it reads',
      body: 'It reads the findings of a run. An AI review also gives its model page text and screenshots. For an app that is not public, the skill asks before that.',
    },
    { title: 'The report: when you send it', body: 'It holds screenshots, request logs and your user name. Look at it first, and never send a `traces/` folder: it holds the session cookie.' },
  ],
  link: { label: 'What the AI review sends', href: `${REPO}/blob/main/docs/review.md` },
} as const;

/* ---------------------------------------------------------------- CLI only */

export type Labelled = { label: string; lines: readonly Line[]; note?: string };

export const cliOnly = {
  id: 'cli-only',
  kicker: 'Without an agent',
  title: { a: 'The CLI on its ', em: 'own', b: '.' } satisfies Head,
  body: 'The same checks, with no agent and no AI.',
  steps: [
    { label: '1. Install', lines: [{ text: `npm i -D smokejumper@${PIN}` }, { text: `npx playwright@${PLAYWRIGHT} install chromium` }] },
    {
      label: '2. Crawl your running app',
      lines: [{ text: 'npx smokejumper crawl http://localhost:3000 --dev-server --max-pages 20' }],
      note: 'It follows links and never clicks or submits. Exit code 0 is a pass, 1 means something must be fixed.',
    },
    { label: '3. Open the report', lines: [{ text: 'npx smokejumper report' }] },
    {
      label: '4. Set up the project, when you want to keep it',
      lines: [{ text: 'npx smokejumper init' }],
      note: 'Writes the config, a specs folder and the `.gitignore` lines. Before that, keep `.smokejumper/` out of git yourself.',
    },
  ] satisfies Labelled[],
  link: { label: 'What the config can hold', href: './how.html#config' },
} as const;

/* ---------------------------------------------------------------- help */

export type Help = { title: string; body: string; lines?: readonly Line[]; link: { label: string; href: string } };

export const help = {
  id: 'help',
  kicker: 'Help',
  title: { a: 'If it ', em: 'stalls', b: '.' } satisfies Head,
  items: [
    {
      title: 'The skill does not install',
      body: 'Do step 1 of the CLI above, then copy in the skill the package carries:',
      lines: [{ text: 'npx smokejumper skills install' }],
      link: { label: 'Quickstart, also for pnpm and Yarn', href: `${REPO}/blob/main/docs/quickstart.md` },
    },
    {
      title: 'Your pages need a sign-in',
      body: 'After `init`, sign in once by hand. `user` is a name from your config.',
      lines: [{ text: 'npx smokejumper auth login user' }],
      link: { label: 'Sign-in, step by step', href: `${REPO}/blob/main/docs/cli.md#signed-in-safety` },
    },
    {
      title: 'You want it gone',
      body: 'Six steps, the saved sign-ins first.',
      link: { label: 'Remove smokejumper', href: `${REPO}/blob/main/docs/uninstall.md` },
    },
    {
      title: 'Something is wrong or unclear',
      body: 'Tell us, false alarms above all. Leave out anything private.',
      link: { label: 'Open an issue', href: `${REPO}/issues` },
    },
  ] satisfies Help[],
} as const;

export const tryFooter = `smokejumper ${PIN} \u00b7 Apache-2.0 \u00b7 This page loads nothing from outside its own files.`;

/** Every shell command the page shows. scripts/check-commands.mjs checks each against the docs and the skill. */
export const tryCommandLines: string[] = [
  ...steps.items.flatMap((s: Step) => (s.lines ?? []).map((l) => l.text)),
  ...cliOnly.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...help.items.flatMap((s: Help) => (s.lines ?? []).map((l) => l.text)),
];

/** Every slash command the page shows beside a prompt. check-commands.mjs checks each against commands/. */
export const trySlashLines: string[] = prompts.items.flatMap((p) => ('command' in p && p.command ? [p.command] : []));

/** Every prompt the page tells a user to say, with the place in the skill that routes it. */
export const tryPrompts: readonly { say: string; ground: { file: string; phrase: string } }[] = prompts.items.map((p) => ({
  say: p.say,
  ground: p.ground,
}));
