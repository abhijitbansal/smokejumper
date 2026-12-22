// Signs in once for specs that set `auth: user` (auth.user in the smokejumper config).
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
  await page.goto(`${baseURL}/login`);
  await page.getByLabel('Email').fill(process.env.SMOKEJUMPER_USER_EMAIL ?? '');
  await page.getByLabel('Password').fill(process.env.SMOKEJUMPER_USER_PASSWORD ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}
