interface SetupPage {
  goto(url: string): Promise<unknown>;
  getByRole(role: 'button', options: { name: string }): { click(): Promise<void> };
  waitForURL(url: string): Promise<void>;
}

export default async function setup({ page, baseURL }: { page: SetupPage; baseURL: string }): Promise<void> {
  await page.goto(`${baseURL}/login`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/account');
}
