// When a job on GitHub may go on without a login (0.10.0): only when GitHub itself withholds the secrets, for a pull request from a fork
// or for Dependabot, and only for the sign-ins that then lack a variable. Every other missing variable stays an error.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveConfig, type Spec } from '@smokejumper/spec';
import { maskedCi, secretsWithheld, withheldInReport, withheldOf } from '../src/ci/withheld';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sj-event-'));
});
afterAll(() => rm(dir, { recursive: true }));

let files = 0;
const event = async (body: unknown): Promise<string> => {
  const path = join(dir, `event-${files++}.json`);
  await writeFile(path, typeof body === 'string' ? body : JSON.stringify(body));
  return path;
};
const pull = (head: string | null, base = 'me/app') => ({ pull_request: { head: { repo: head === null ? null : { full_name: head } }, base: { repo: { full_name: base } } } });
const onGitHub = async (body: unknown, over: Record<string, string> = {}) => ({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_ACTOR: 'someone', GITHUB_EVENT_PATH: await event(body), ...over });

describe('secretsWithheld', () => {
  it.each([
    ['a fork', pull('someone/app'), 'fork'],
    ['a fork that was deleted', pull(null), 'fork'],
    ['a branch of the same repository', pull('me/app'), null],
    ['a push', { ref: 'refs/heads/main' }, null],
    ['a file that is no JSON', '{', null],
    ['a file that holds no object', 'null', null],
    ['a file whose pull request is null', { pull_request: null }, null],
  ])('reads the event of %s', async (_what, body, expected) => {
    expect(await secretsWithheld(await onGitHub(body))).toBe(expected);
  });

  it.each([
    ['a pull request', pull('me/app'), 'pull_request'],
    ['a push to its branch', { ref: 'refs/heads/dependabot/npm/x' }, 'push'],
  ])('knows Dependabot by the actor, in %s', async (_what, body, name) => {
    expect(await secretsWithheld(await onGitHub(body, { GITHUB_ACTOR: 'dependabot[bot]', GITHUB_EVENT_NAME: name }))).toBe('dependabot');
  });

  // the events for which GitHub says that Dependabot gets none of the secrets of Actions; every other event gets them
  it.each([
    ['pull_request_review', 'dependabot'], ['pull_request_review_comment', 'dependabot'], ['create', 'dependabot'], ['deployment', 'dependabot'], ['deployment_status', 'dependabot'],
    ['workflow_run', null], ['workflow_dispatch', null], ['schedule', null], ['issue_comment', null], ['', null],
  ])('of Dependabot in the event %s is %s, so a renamed secret stays an error where there are secrets', async (name, expected) => {
    expect(await secretsWithheld(await onGitHub({}, { GITHUB_ACTOR: 'dependabot[bot]', GITHUB_EVENT_NAME: name }))).toBe(expected);
  });

  it('withholds nothing in pull_request_target, which gets the secrets for a fork too', async () => {
    expect(await secretsWithheld(await onGitHub(pull('someone/app'), { GITHUB_EVENT_NAME: 'pull_request_target' }))).toBeNull();
  });

  it('is null without an event file, and off GitHub', async () => {
    expect(await secretsWithheld({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: join(dir, 'none.json') })).toBeNull();
    expect(await secretsWithheld({ ...(await onGitHub(pull('someone/app'))), GITHUB_ACTIONS: '' })).toBeNull();
  });
});

describe('withheldOf', () => {
  const entry = (env?: string[]) => ({ storageState: `${env?.[0] ?? 'none'}.json`, setup: 'a.mjs', ...(env ? { env } : {}) });
  const config = () => resolveConfig({ baseURL: 'http://x', auth: { user: entry(['USER_EMAIL', 'USER_PW']), admin: entry(['ADMIN_PW']), open: entry() } }, dir, null);
  const used = ['user', 'admin', 'open', 'user'];

  it('names the sign-ins in use that lack a variable, and the variables', async () => {
    const env = { ...(await onGitHub(pull('someone/app'))), USER_EMAIL: 'ci@example.test', USER_PW: '', ADMIN_PW: 'set' };
    expect(await withheldOf(config(), used, env)).toEqual({ why: 'fork', signIns: ['user'], missing: ['USER_PW'] });
  });

  it('is null for a fork that has every variable, and for a sign-in that nothing uses', async () => {
    const fork = await onGitHub(pull('someone/app'));
    expect(await withheldOf(config(), used, { ...fork, USER_EMAIL: 'a', USER_PW: 'b', ADMIN_PW: 'c' })).toBeNull();
    expect(await withheldOf(config(), ['open'], fork)).toBeNull();
  });

  it('leaves a name that the config does not have to the run, which says where it stands', async () => {
    expect(await withheldOf(config(), ['nobody', 'constructor'], await onGitHub(pull('someone/app')))).toBeNull();
  });

  it('is null for a branch of the same repository, whatever is missing', async () => {
    expect(await withheldOf(config(), used, await onGitHub(pull('me/app')))).toBeNull();
  });

  it('is null for a sign-in whose state is saved, which needs no variable', async () => {
    const root = join(dir, 'saved');
    await mkdir(root);
    await writeFile(join(root, 's.json'), '{}');
    const saved = resolveConfig({ baseURL: 'http://x', auth: { user: { storageState: 's.json', setup: 'a.mjs', env: ['USER_PW'] } } }, root, null);
    expect(await withheldOf(saved, ['user'], await onGitHub(pull('someone/app')))).toBeNull();
  });
});

describe('what a report keeps of it', () => {
  it('has the secrets of the run taken out of the names', () => {
    const ci = { ai: 'off' as const, withheld: { why: 'fork' as const, signIns: ['user'], specs: ['page-long-password-1'], more: 0 } };
    expect(maskedCi(ci, (text) => text.replaceAll('long-password-1', 'REDACTED'))).toEqual({ ai: 'off', withheld: { why: 'fork', signIns: ['user'], specs: ['page-REDACTED'], more: 0 } });
  });

  it('names at most 50 specs, and counts the others', () => {
    const specs = Array.from({ length: 52 }, (_, i) => ({ id: `s${i}`, frontmatter: { auth: 'user' } })) as unknown as Spec[];
    const kept = withheldInReport({ why: 'fork', signIns: ['user'], missing: ['USER_PW'] }, specs).withheld;
    expect([kept?.specs.length, kept?.more, kept?.signIns]).toEqual([50, 2, ['user']]);
  });
});
