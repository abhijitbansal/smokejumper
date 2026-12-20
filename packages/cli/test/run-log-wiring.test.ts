// The run log of the working commands (D344): what each command hands to its log. `session.test.ts` pins the log itself; this file
// pins the commands, which a log that is never given a config or a result cannot show.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

const SPEC = '---\nroute: /page\npurpose: test\nstatus: approved\n---\n';

const projectWith = (extra: object) =>
  tempProject({
    'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: 'http://localhost:3000', framework: 'generic', auth: { user: { storageState: '.auth/user.json' } }, ...extra })};\n`,
    'smokejumper/specs/page.md': SPEC,
  });

/** a log folder that does not exist yet: a command that writes nothing leaves it missing */
const missingLogDir = async (): Promise<string> => join(await makeTempDir('sj-wiring-'), 'logs');

describe('logs.keep 0 on an exit before the run folder (D344)', () => {
  // each of these reads the config, then exits 2 before `buildRunReport`
  it.each([
    ['run --base-url that is no http(s) URL', ['run', '--base-url', 'ftp://example.test'], 'is not an http(s) URL'],
    ['run --spec that matches no spec', ['run', '--spec', 'nope'], 'matches no spec'],
    ['crawl --auth that names no auth', ['crawl', 'http://localhost:3000/', '--auth', 'nope'], 'unknown auth'],
  ])('%s makes no log folder and no file with keep 0', async (_name, argv, message) => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({ logs: { keep: 0 } }), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(argv, f.io)).toBe(2);

    expect(f.stderr()).toContain(message);
    expect(f.stderr()).not.toContain('run log is off');
    expect(existsSync(logDir)).toBe(false);
  });

  it.each([
    ['run --base-url that is no http(s) URL', ['run', '--base-url', 'ftp://example.test']],
    ['run --spec that matches no spec', ['run', '--spec', 'nope']],
    ['crawl --auth that names no auth', ['crawl', 'http://localhost:3000/', '--auth', 'nope']],
  ])('control: %s writes one log with the default keep', async (_name, argv) => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({}), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(argv, f.io)).toBe(2);

    const [file, ...rest] = readdirSync(logDir);
    expect(rest).toEqual([]);
    const lines = readFileSync(join(logDir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string });
    expect(lines.map((l) => l.event)).toEqual(['start', 'error', 'end']);
  });

  it('a crawl of another site uses the default keep, as the config says, and the refusal is logged', async () => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({ logs: { keep: 0 } }), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(['crawl', 'http://other.example:3001/', '--auth', 'user'], f.io)).toBe(2);

    expect(f.stderr()).toContain('--auth is refused');
    const [file, ...rest] = readdirSync(logDir);
    expect(rest).toEqual([]);
    const lines = readFileSync(join(logDir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string });
    expect(lines.map((l) => l.event)).toEqual(['start', 'error', 'end']);
  });
});
