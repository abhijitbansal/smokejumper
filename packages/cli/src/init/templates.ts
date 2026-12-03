/** The impact-map adapters init can write (the other three framework values run generic, D31). */
export const INIT_FRAMEWORKS = ['nextjs-app', 'generic'] as const;
export type InitFramework = (typeof INIT_FRAMEWORKS)[number];

/** The app's URL in the templates: the default port of Next.js and most dev servers. */
export const DEFAULT_BASE_URL = 'http://localhost:3000';

/** `defineConfig` is the identity function, so this file loads as the plain object it spells out. */
export function configTemplate(framework: InitFramework, authSetupFile = 'smokejumper/auth.setup.ts'): string {
  return `import { defineConfig } from 'smokejumper';

export default defineConfig({
  // The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.
  baseURL: process.env.PREVIEW_URL ?? '${DEFAULT_BASE_URL}',
  // Impact-map adapter for \`smokejumper run --changed\`: nextjs-app or generic.
  framework: '${framework}',
  // Specs that set \`auth: user\` sign in once with this script; the session is kept in .auth/ (git-ignored).
  auth: { user: { storageState: '.auth/user.json', setup: '${authSetupFile}' } },
});
`;
}

export const AUTH_SETUP_TEMPLATE = `// Signs in once for specs that set \`auth: user\` (auth.user in the smokejumper config).
// smokejumper runs this when .auth/user.json is missing, then saves the browser session there.
// Change the steps to match your sign-in page. Keep credentials in environment variables,
// never in this file.

interface SetupPage {
  goto(url: string): Promise<unknown>;
  getByLabel(text: string): { fill(value: string): Promise<void> };
  getByRole(role: 'button', options: { name: string }): { click(): Promise<void> };
  waitForURL(url: string | RegExp | ((url: URL) => boolean)): Promise<void>;
}

export default async function setup({ page, baseURL }: { page: SetupPage; baseURL: string }): Promise<void> {
  await page.goto(\`\${baseURL}/login\`);
  await page.getByLabel('Email').fill(process.env.SMOKEJUMPER_USER_EMAIL ?? '');
  await page.getByLabel('Password').fill(process.env.SMOKEJUMPER_USER_PASSWORD ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}
`;

export const WORKFLOW_TEMPLATE = `name: smokejumper

on:
  pull_request: {}

permissions:
  contents: read
  pull-requests: write # the PR comment

jobs:
  smokejumper:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # \`run --changed\` diffs against the base branch
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci # or your package manager's install; smokejumper comes from your devDependencies
      # Start the app here, or delete this step and pass a preview deploy URL as base-url.
      - run: npm run build && (npm start &)
      # smokejumper/action@v1 is the planned release reference. Until it resolves, use the
      # action from the smokejumper repository: abhijitbansal/smokejumper/action@<ref>
      # (a release tag or a commit SHA).
      - uses: smokejumper/action@v1
        with:
          base-url: ${DEFAULT_BASE_URL}
          api-key: \${{ secrets.SMOKEJUMPER_API_KEY }} # optional: without it, flows replay from the cache
`;

/** Appended to .gitignore once each: run directories at any depth (D94) and saved sign-in sessions. */
export const GITIGNORE_LINES: readonly string[] = ['**/.smokejumper/runs/', '.auth/'];
export const GITIGNORE_HEADER = '# smokejumper';
