// F18: what `start.flags` of the run log holds. Only the options the user typed, by their long names; never a value and never an
// option that Commander filled in (`--no-model` makes `model: true` when it is not typed).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

const SPEC = '---\nroute: /page\npurpose: test\nstatus: approved\n---\n';
const project = () =>
  tempProject({
    'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: 'http://localhost:3000', framework: 'generic' })};\n`,
    'smokejumper/specs/page.md': SPEC,
  });

/** runs the command line in a project (its own log folder) and returns the flags of the `start` line, sorted */
async function startFlags(argv: string[], cwdOf: () => Promise<string> = project): Promise<string[]> {
  const logDir = join(await makeTempDir('sj-flags-'), 'logs');
  const f = fakeIo(await cwdOf(), { SMOKEJUMPER_LOG_DIR: logDir });
  expect(await runCli(argv, f.io)).toBe(2); // every command line here ends in a usage error, after the log's `start`
  const [file, ...rest] = readdirSync(logDir);
  expect(rest).toEqual([]);
  const lines = readFileSync(join(logDir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; flags?: string[] });
  return [...(lines.find((l) => l.event === 'start')?.flags ?? [])].sort();
}

describe('start.flags of the run log (F18)', () => {
  it('a bare run names the option it was given and none that Commander defaults (--no-model, --no-judge)', async () => {
    expect(await startFlags(['run', '--spec', 'nope'])).toEqual(['--spec']);
  });

  it('run --no-model is told apart from a run without it', async () => {
    const without = await startFlags(['run', '--spec', 'nope']);
    const given = await startFlags(['run', '--spec', 'nope', '--no-model']);
    expect(without).not.toContain('--no-model');
    expect(given).toEqual(['--no-model', '--spec']);
  });

  it('names the global options too, and an argument is not an option', async () => {
    expect(await startFlags(['--quiet', 'crawl', 'http://localhost:3000/', '--auth', 'nope'])).toEqual(['--auth', '--quiet']);
  });

  it('never holds a value', async () => {
    const flags = await startFlags(['run', '--spec', 'a-value-nobody-may-read']);
    expect(flags.join(' ')).not.toContain('a-value-nobody-may-read');
  });

  it('plan names --ingest and not the --no-model that Commander defaults', async () => {
    expect(await startFlags(['plan', '--ingest', 'missing-answer.json'])).toEqual(['--ingest']);
  });

  it('review names what it was given and not --no-spec-refresh when it was not typed', async () => {
    expect(await startFlags(['review', 'unknown-run', '--max-pages', '3'])).toEqual(['--max-pages']);
    expect(await startFlags(['review', 'unknown-run', '--no-spec-refresh'])).toEqual(['--no-spec-refresh']);
  });

  it('analyze names --no-compare only when it was typed', async () => {
    expect(await startFlags(['analyze', 'unknown-run'])).toEqual([]);
    expect(await startFlags(['analyze', 'unknown-run', '--no-compare'])).toEqual(['--no-compare']);
  });
});
