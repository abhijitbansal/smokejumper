/**
 * Every word of the CI page lives here (the other pages: content.ts, try-content.ts, how-content.ts). It is a start, not a
 * manual: detail goes to docs/action.md, and check-build.mjs fails above its word limit. The facts come from docs/action.md,
 * docs/cli.md (`init`, `ci`) and skills/smokejumper/references/ci.md; scripts/check-commands.mjs checks each command, each
 * prompt, the name of each setting in a block of YAML and the version against them. No script reads the sentences: a command or
 * a setting named there is checked by hand.
 */

import type { Head } from './content';

const REPO = 'https://github.com/abhijitbansal/smokejumper';

/** The release the page installs. check-commands fails when it is not the pin of try-content.ts. */
export const CI_PIN = '0.10.0';

export const ciMeta = {
  title: `Set up smokejumper ${CI_PIN} in CI`,
  description: 'Check every pull request with smokejumper on GitHub Actions: set it up by asking your coding agent, or by hand with one command. A new config only reports, and needs no API key.',
} as const;

export const ciHero = {
  kicker: `CI \u00b7 smokejumper ${CI_PIN}`,
  title: { a: 'Check every pull ', em: 'request', b: '.' } satisfies Head,
  sub: 'A GitHub job opens your app in a real browser and writes what it found in one comment.',
  chips: ['No API key', 'A new config only reports', 'Apps and plain HTML sites'],
  chipsLabel: 'Good to know',
} as const;

export const ciToc = {
  label: 'On this page',
  items: [
    { id: 'agent', label: 'With your agent' },
    { id: 'by-hand', label: 'By hand' },
    { id: 'settings', label: 'The settings' },
    { id: 'result', label: 'The result' },
  ],
} as const;

/* ---------------------------------------------------------------- with the skill */

export const agent = {
  id: 'agent',
  kicker: 'With your coding agent',
  title: { a: 'Say it, answer once, ', em: 'commit', b: '.' } satisfies Head,
  body: 'The skill writes both files and tries the job first.',
  steps: [
    {
      title: 'Install the skill',
      body: 'In the folder of your project:',
      lines: [{ text: 'npx skills add abhijitbansal/smokejumper --skill smokejumper -a claude-code -y' }],
    },
    {
      title: 'Ask for it',
      body: 'It asks you once: what to test, report or block, and whether AI may run. The recommended answers need no key.',
      lines: [{ text: 'Use smokejumper to set up CI for this project' }],
      say: true,
    },
    {
      title: 'Look, then commit',
      body: 'It shows the files and the first results, and commits only when you say so.',
    },
  ],
  later: {
    label: 'When a job fails later, ask:',
    lines: [{ text: 'Read the failed CI job of my pull request and fix what smokejumper found' }],
  },
} as const;

/** Every prompt of the page, with the place in the skill that routes it (check-commands.mjs). */
export const ciPrompts: readonly { say: string; ground: { file: string; phrase: string } }[] = [
  { say: agent.steps[1].lines[0].text, ground: { file: 'SKILL.md', phrase: 'set up CI' } },
  { say: agent.later.lines[0].text, ground: { file: 'SKILL.md', phrase: 'failed CI job' } },
];

/* ---------------------------------------------------------------- without it */

export const byHand = {
  id: 'by-hand',
  kicker: 'Without an agent',
  title: { a: 'One command writes ', em: 'both', b: ' files.' } satisfies Head,
  body: 'A workflow that stays the same, and a config.',
  steps: [
    { label: '1. Install', lines: [{ text: `npm i -D smokejumper@${CI_PIN}` }, { text: 'npx playwright@1.64.1 install chromium' }], note: 'With pnpm or Yarn: `pnpm add -D` or `yarn add -D`.' },
    {
      label: '2. Write the workflow and the config',
      lines: [{ text: 'npx smokejumper init --ci' }],
      note: 'It overwrites nothing. Work through each `fill in` and `check` line it prints. No pull requests? Add `--on push`.',
    },
    {
      label: '3. See what the job will do',
      lines: [{ text: 'npx smokejumper ci --print' }],
      note: 'It starts nothing. `gate off` means report only.',
    },
    {
      label: '4. Try the job on your computer',
      lines: [{ text: 'npx smokejumper ci' }],
      note: 'Build your app and stop your server first.',
    },
    {
      label: '5. Commit both files and open a pull request',
      lines: [{ text: 'git add .github/workflows/smokejumper.yml smokejumper.config.yaml' }],
      note: 'Also add `package.json`, its lockfile and the other files of step 2.',
    },
  ],
  html: {
    label: 'Plain HTML, with no `package.json`',
    body: `Skip the first line of step 1, and write \`npx --yes smokejumper@${CI_PIN}\` in place of \`npx smokejumper\`. Step 2 is then:`,
    lines: [{ text: `npx --yes smokejumper@${CI_PIN} init --ci` }],
  },
} as const;

/* ---------------------------------------------------------------- the settings */

export const settings = {
  id: 'settings',
  kicker: 'The settings',
  title: { a: 'Change the config, not the ', em: 'workflow', b: '.' } satisfies Head,
  body: 'Most of it is the `ci` block of `smokejumper.config.yaml`.',
  cards: [
    {
      name: 'What to test',
      body: '`auto` runs the specs your change touches, or crawls while no spec is approved. Or choose `specs`, `crawl` or `both`.',
      yaml: ['ci:', '  test: auto'],
    },
    {
      name: 'Report, or block',
      body: 'The job only reports. Without this line, a finding that must be fixed fails it.',
      yaml: ['ci:', '  gate: false'],
    },
    {
      name: 'Start your app',
      body: 'Its command and address.',
      yaml: ['ci:', '  app:', '    start: npm start', '    url: http://localhost:3000'],
    },
    {
      name: 'Or serve a folder',
      body: 'The folder with `index.html`.',
      yaml: ['ci:', '  app:', '    serve: docs'],
    },
    {
      name: 'An app with a login',
      body: 'Your script signs in with a test account from GitHub secrets. A public repository does not upload that report.',
      yaml: ['crawl:', '  auth: user'],
    },
    {
      name: 'AI, if you want it',
      body: 'Off by default. It works on approved specs, not in a crawl, and sends page text and screenshots to your provider.',
      yaml: ['model:', '  baseURL: https://openrouter.ai/api/v1', '  name: your-model-id', 'budget:', '  maxUsdPerRun: 0.25', 'ci:', '  ai: "on"'],
    },
    {
      name: 'Its key is a secret',
      body: 'Type it when GitHub asks. A fork never gets it.',
      lines: ['gh secret set SMOKEJUMPER_API_KEY'],
    },
  ],
  more: { label: 'Logins, previews, monorepos and every option', href: `${REPO}/blob/main/docs/action.md` },
} as const;

/* ---------------------------------------------------------------- the result */

export const result = {
  id: 'result',
  kicker: 'The result',
  title: { a: 'One comment, and a ', em: 'verdict', b: '.' } satisfies Head,
  body: 'Each push updates the comment. The full report, with screenshots, is an artifact of the job.',
  exitsLabel: 'What the exit code says',
  exits: [
    { code: '0', body: 'Passed. With `gate: false`, still read the comment.' },
    { code: '1', body: 'Something must be fixed.' },
    { code: '2', body: 'A bad setting, a failed sign-in, or an app that did not start. This fails the job with `gate: false` too.' },
    { code: '3', body: 'Not everything was checked; the comment says why. A page did not finish: run it again. If it comes back, add `concurrency: 1`, outside `ci`. Out of time: raise `budget.maxMinutes`.' },
  ],
  cost: 'A private repository pays with its GitHub Actions minutes.',
  more: { label: 'Something is wrong? Open an issue', href: `${REPO}/issues` },
} as const;

export const ciFooter = `smokejumper ${CI_PIN} \u00b7 Apache-2.0 \u00b7 This page loads nothing from outside its own files.`;

/** Every shell command the page shows (check-commands.mjs, check-build.mjs). */
export const ciCommandLines: readonly string[] = [
  agent.steps[0].lines[0].text,
  ...byHand.steps.flatMap((s) => s.lines.map((l) => l.text)),
  ...byHand.html.lines.map((l) => l.text),
  ...settings.cards.flatMap((c) => ('lines' in c ? c.lines : [])),
];
