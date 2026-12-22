import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';

// `npm publish` does not apply `publishConfig`, so the published types would point at src/, which the package does not
// hold (D171). `prepublishOnly` runs before a publish and never on an install or a pack. Nothing here publishes anything.

const cliDir = fileURLToPath(new URL('../', import.meta.url));
const RIGHT_COMMAND = 'npx -y pnpm@12.23.0 changeset publish';

/** `file args` in packages/cli with none of the npm_* variables of the script that runs the tests, then `over`. */
async function run(file: string, args: string[], over: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith('npm_')));
  const env = { ...clean, ...over };
  return new Promise((done) => {
    execFile(file, args, { cwd: cliDir, env }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1, stdout, stderr });
    });
  });
}

describe('publishing packages/cli', () => {
  // the hook as npm runs it before `npm publish`: npm sets the user agent itself
  it('is stopped under npm, with the command to use instead', async () => {
    const offline = { npm_config_cache: await makeTempDir('sj-npm-cache-'), npm_config_update_notifier: 'false' };

    const r = await run('npm', ['run', 'prepublishOnly'], offline);

    expect(r.code).toBe(1);
    expect(r.stderr).toContain('error: publish smokejumper with pnpm, not npm');
    expect(r.stderr).toContain(RIGHT_COMMAND);
    expect(r.stderr).toContain('Nothing was published.');
  });

  // the user agents measured in a lifecycle script of pnpm 12.23.0 (also under `changeset publish`, which runs `pnpm publish`)
  it.each([
    ['pnpm', { npm_config_user_agent: 'pnpm/12.23.0 npm/? node/? darwin arm64' }],
    ['a caller that names no package manager', {}],
  ])('goes on under %s', async (_who, env) => {
    const r = await run(process.execPath, ['scripts/prepublish-guard.mjs'], env);

    expect(r).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});
