// Signs in with the variables that auth.user.env of the config names.
export default async ({ page, baseURL }) => {
  await page.goto(new URL('/login', baseURL).href);
  await page.getByLabel('Email').fill(process.env.SMOKEJUMPER_USER_EMAIL);
  await page.getByLabel('Password').fill(process.env.SMOKEJUMPER_USER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 10_000 });
};
