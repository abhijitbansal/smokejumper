// What `init --ci` writes for an app with a login (0.10.0): the variables of the sign-in on the step of the Action, switched on only
// when the config uses the sign-in, and the commands that create the secrets, with no value anywhere.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit } from '../src/commands/init';
import { cliVersion } from '../src/version';
import { fakeIo } from './fake-io';

const WORKFLOW = '.github/workflows/smokejumper.yml';
const CONFIG = 'smokejumper.config.yaml';
const NPM = {
  'package.json': JSON.stringify({ name: 'shop', scripts: { start: 'next start' }, devDependencies: { smokejumper: cliVersion() } }),
  'package-lock.json': '{}',
};
const SHOP = { storageState: '.auth/shop.json', setup: 'smokejumper/shop.mjs', env: ['SHOP_USER', 'SHOP_PW'] };
const ADMIN = { storageState: '.auth/admin.json', setup: 'smokejumper/admin.mjs', env: ['ADMIN_PW', 'SHOP_USER'] };
const config = (over: Record<string, unknown>): string => stringify({ baseURL: 'http://localhost:3000', ...over });
const spec = (status: string, auth?: string): string => stringify({ orders: { route: '/orders', status, purpose: 'The orders are listed.', ...(auth === undefined ? {} : { auth }) } });

async function init(files: Record<string, string>, env: Record<string, string> = {}) {
  const dir = await makeTempDir('init-ci-login');
  for (const [rel, content] of Object.entries({ '.git/HEAD': 'ref: refs/heads/main\n', ...NPM, ...files })) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  const f = fakeIo(dir, env);
  expect(await runInit({ ci: true }, f.io), f.stderr()).toBe(0);
  const text = await readFile(join(dir, WORKFLOW), 'utf8');
  return { dir, text, env: envOfAction(text), stdout: f.stdout(), stderr: f.stderr() };
}

function envOfAction(workflow: string): unknown {
  const { jobs } = parse(workflow) as { jobs: { smokejumper?: { steps: Array<{ uses?: string; env?: unknown }> } } };
  return jobs.smokejumper?.steps.find((step) => step.uses?.startsWith('abhijitbansal/smokejumper/action@'))?.env;
}

/** What a person does to switch the login on: the mark comes off the `env:` line and the lines below it. */
function switchedOn(workflow: string): string {
  const lines = workflow.split('\n');
  const at = lines.indexOf('        # env:');
  if (at === -1) throw new Error(`no commented env: line in\n${workflow}`);
  return lines.map((line, i) => (i >= at ? line.replace(/^( {8})# /, '$1') : line)).join('\n');
}

describe('init --ci and the login of the app', () => {
  it('leaves the variables of the login off for a new config, ready to be switched on', async () => {
    const r = await init({});

    expect(r.env).toBeUndefined();
    expect(envOfAction(switchedOn(r.text))).toEqual({
      SMOKEJUMPER_USER_EMAIL: '${{ secrets.SMOKEJUMPER_USER_EMAIL }}',
      SMOKEJUMPER_USER_PASSWORD: '${{ secrets.SMOKEJUMPER_USER_PASSWORD }}',
    });
    expect(r.stdout).toContain('if the app has a login');
    expect(r.stdout).toContain('gh secret set SMOKEJUMPER_USER_EMAIL && gh secret set SMOKEJUMPER_USER_PASSWORD');
  });

  it('names the same variables in the config, which still loads when its comment is followed', async () => {
    const r = await init({});
    const file = join(r.dir, CONFIG);
    const text = await readFile(file, 'utf8');

    expect((await loadConfig(r.dir, undefined, { env: {} }))?.auth.user?.env).toEqual(['SMOKEJUMPER_USER_EMAIL', 'SMOKEJUMPER_USER_PASSWORD']);
    expect(text).toContain('delete `setup` and `env`');
    await writeFile(file, text.replace(/^ {4}(?:setup|env): .*\n/gm, ''));
    expect((await loadConfig(r.dir, undefined, { env: {} }))?.auth).toEqual({ user: { storageState: '.auth/user.json' } });
  });

  it.each([
    ['the crawl', { crawl: { auth: 'shop' } }, {}],
    ['an approved spec', {}, { 'smokejumper/specs/orders.yaml': spec('approved', 'shop') }],
    ['an approved spec in the folder that the config names', { specsDir: 'qa' }, { 'qa/orders.yaml': spec('approved', 'shop') }],
  ])('switches them on, with the names of the config, for a sign-in that %s uses', async (_who, settings, files) => {
    const r = await init({ [CONFIG]: config({ auth: { shop: SHOP, admin: ADMIN }, ...settings }), ...files }, { SHOP_USER: 'someone@example.test', SHOP_PW: 'not-a-secret-1' });

    expect(r.env).toEqual({ SHOP_USER: '${{ secrets.SHOP_USER }}', SHOP_PW: '${{ secrets.SHOP_PW }}' });
    expect(r.stdout).toContain('gh secret set SHOP_USER && gh secret set SHOP_PW');
    for (const value of ['someone@example.test', 'not-a-secret-1']) expect(r.text + r.stdout + r.stderr).not.toContain(value);
  });

  it('writes a variable that two sign-ins share once', async () => {
    const r = await init({ [CONFIG]: config({ auth: { shop: SHOP, admin: ADMIN }, crawl: { auth: 'shop' } }), 'smokejumper/specs/orders.yaml': spec('approved', 'admin') });

    expect(r.env).toEqual({ SHOP_USER: '${{ secrets.SHOP_USER }}', SHOP_PW: '${{ secrets.SHOP_PW }}', ADMIN_PW: '${{ secrets.ADMIN_PW }}' });
  });

  it.each([
    ['only a draft uses the sign-in', spec('draft', 'shop')],
    ['the approved spec uses none', spec('approved')],
  ])('leaves them off, with the names of the config, when %s', async (_why, orders) => {
    const r = await init({ [CONFIG]: config({ auth: { shop: SHOP } }), 'smokejumper/specs/orders.yaml': orders });

    expect(r.env).toBeUndefined();
    expect(envOfAction(switchedOn(r.text))).toEqual({ SHOP_USER: '${{ secrets.SHOP_USER }}', SHOP_PW: '${{ secrets.SHOP_PW }}' });
  });

  it.each([
    ['names no variable', { setup: SHOP.setup }, 'check auth.shop: it has no env, so the workflow cannot pass what its script reads'],
    ['has no script', {}, 'check auth.shop: it has no setup script, and the saved sign-in of this computer is not in CI'],
  ])('says what is missing when the sign-in in use %s', async (_what, settings, line) => {
    const r = await init({ [CONFIG]: config({ auth: { shop: { storageState: SHOP.storageState, ...settings } }, crawl: { auth: 'shop' } }) });

    expect(r.env).toBeUndefined();
    expect(r.stdout).toContain(line);
  });

  it.each([
    ['one of them is not valid', { 'smokejumper/specs/a.yaml': 'orders:\n  route: 7\n' }, 'warning: could not read every spec for the workflow: smokejumper/specs/a.yaml:2: route: '],
    ['two have the same name', { 'smokejumper/specs/a.yaml': spec('approved', 'shop'), 'smokejumper/specs/b.yaml': spec('approved', 'shop') }, 'warning: could not read the specs for the workflow: '],
  ])('still writes the workflow when %s, and says that it could not read the specs', async (_why, specs, warning) => {
    const r = await init({ [CONFIG]: config({ auth: { shop: SHOP } }), ...specs });

    expect(r.env).toBeUndefined();
    expect(r.stderr).toContain(warning);
  });

  it('says that GitHub takes no secret with the name of a variable that starts with GITHUB_', async () => {
    const r = await init({ [CONFIG]: config({ auth: { shop: { ...SHOP, env: ['GITHUB_USER', 'SHOP_PW'] } }, crawl: { auth: 'shop' } }) });

    expect(r.stdout).toContain('check auth.shop: GitHub takes no secret with a name that starts with GITHUB_, so rename GITHUB_USER in its env and its script');
  });
});

// whoever set CI up with an earlier version has the workflow, and runs init --ci again for what is new
describe('init --ci with a workflow that is there', () => {
  const MINE = 'name: mine\non: push\njobs: {}\n';
  const LINES = '        env:\n          SHOP_USER: ${{ secrets.SHOP_USER }}\n          SHOP_PW: ${{ secrets.SHOP_PW }}';

  it('changes nothing in it, and prints the lines of the login to add and the commands for the secrets', async () => {
    const r = await init({ [WORKFLOW]: MINE, [CONFIG]: config({ auth: { shop: SHOP }, crawl: { auth: 'shop' } }) });

    expect(r.text).toBe(MINE);
    expect(r.stdout).toContain(`fill in the login: add these lines to the step of the Action in ${WORKFLOW}, which init does not change:\n${LINES}\n`);
    expect(r.stdout).toContain('gh secret set SHOP_USER && gh secret set SHOP_PW');
  });

  it('prints no line to add when the workflow names every variable', async () => {
    const r = await init({ [WORKFLOW]: `${MINE}# SHOP_USER SHOP_PW\n`, [CONFIG]: config({ auth: { shop: SHOP }, crawl: { auth: 'shop' } }) });

    expect(r.stdout).not.toContain('fill in the login');
  });

  it('prints the whole ci block for a config that has none, and what keeps the sign-in from working', async () => {
    const r = await init({ [WORKFLOW]: MINE, [CONFIG]: config({ auth: { shop: { storageState: SHOP.storageState, setup: SHOP.setup } }, crawl: { auth: 'shop' } }) });

    expect(r.stdout).toContain(`fill in ci.app: add these lines to ${CONFIG}, which init does not change:\nci:\n`);
    expect(r.stdout).toContain('check auth.shop: it has no env');
  });

  it('asks for nothing when the config has a ci block and no sign-in is used', async () => {
    const r = await init({ [WORKFLOW]: MINE, [CONFIG]: config({ ci: { app: { start: 'npm start' } } }) });

    expect(r.stdout).not.toMatch(/fill in|gh secret set/);
  });
});
