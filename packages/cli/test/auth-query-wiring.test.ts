// `auth from-chrome` hands `crawl.excludeQuery` of the config to both visits that ask `baseURL` by hand: the one before
// the copy and the check after it.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuthDeps } from '../src/commands/auth';
import { countingLoads, ENDPOINT, ORIGIN, project, run, signedIn, USER } from './auth-from-chrome-shared';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

describe('the visits of auth that carry access', () => {
  it('are both told which queries act', async () => {
    const cwd = await project();
    const config = { baseURL: `${ORIGIN}/app`, auth: USER, http: { headers: { 'x-bypass': '1' } }, crawl: { excludeQuery: ['action=delete'] } };
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml(config));
    const stops: boolean[] = [];
    const refuseBeforeLoad: AuthDeps['refuseBeforeLoad'] = async (_url, options) => {
      stops.push(options.skip(new URL(`${ORIGIN}/#/cart?action=delete`)));
      return undefined;
    };

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: countingLoads().launch, refuseBeforeLoad }, fakeIo(cwd));

    expect(stops).toEqual([true, true]);
  });
});
