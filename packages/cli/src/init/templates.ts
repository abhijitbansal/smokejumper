/** The impact-map adapters init can write (the other three framework values run generic, D31). */
export const INIT_FRAMEWORKS = ['nextjs-app', 'astro', 'vite', 'generic'] as const;
export type InitFramework = (typeof INIT_FRAMEWORKS)[number];

/** The app's URL in the templates: the default port of Next.js and most dev servers. */
export const DEFAULT_BASE_URL = 'http://localhost:3000';

/** The dev server's default URL per framework: Astro serves on 4321 and Vite on 5173; Next.js and generic keep 3000. */
export function defaultBaseUrl(framework: InitFramework): string {
  if (framework === 'astro') return 'http://localhost:4321';
  if (framework === 'vite') return 'http://localhost:5173';
  return DEFAULT_BASE_URL;
}

/** `defineConfig` is the identity function, so this file loads as the plain object it spells out. */
export function configTemplate(framework: InitFramework, authSetupFile = 'smokejumper/auth.setup.ts'): string {
  return `import { defineConfig } from 'smokejumper';

export default defineConfig({
  // The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.
  baseURL: process.env.PREVIEW_URL ?? '${defaultBaseUrl(framework)}',
  // Impact-map adapter for \`smokejumper run --changed\`: nextjs-app, astro, vite or generic.
  framework: '${framework}',
  // Specs that set \`auth: user\` use the session in .auth/user.json (git-ignored). The setup script signs in to make it;
  // or delete \`setup\` and run \`npx smokejumper auth from-chrome user\` to copy the sign-in from your Chrome.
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

/** Appended to .gitignore once each: run directories at any depth (D94) and saved sign-in sessions. */
export const GITIGNORE_LINES: readonly string[] = ['**/.smokejumper/runs/', '.auth/'];
export const GITIGNORE_HEADER = '# smokejumper';
