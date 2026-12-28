// What a command prints for the next step can be pasted as it stands: every one starts the way this tool was started (one helper,
// `startedAs`), and there is one `next:` line at most.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startedAs } from '../src/next-steps/launcher';
import { contextOf } from '../src/next-steps/emit';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { fakeIo } from './fake-io';
import { outcomeOf } from './next-steps-scenarios';

/** A tool that nobody installed, started as `node <file>`: `npx smokejumper` would download another version. */
async function unInstalled() {
  const dir = await makeTempDir('sj-printed-');
  const entry = join(dir, 'tool', 'cli.js');
  await mkdir(join(dir, 'tool'), { recursive: true });
  await writeFile(entry, '');
  const f = fakeIo(dir, { CI: '', PATH: '/nowhere' });
  f.io.entryFile = entry;
  return { dir, f, node: `node '${entry}'` };
}

describe('the first words of every printed command', () => {
  it('a next: hint starts as the packs do: with node and the file for a tool that nobody installed', async () => {
    const { f, node } = await unInstalled();
    const ctx = await contextOf(f.io, outcomeOf('runs', {}), { flags: [], json: false, quiet: false });

    expect(ctx.prefix).toBe(node);
    expect(await startedAs(f.io)).toBe(node);
  });

  it('init prints one next: line and names its --ci flag, both with those words', async () => {
    const { f, node } = await unInstalled();

    expect(await runCli(['init'], f.io)).toBe(0);

    expect(f.stderr().split('\n').filter((l) => l.startsWith('next: '))).toEqual([`next: start your app, then crawl it: ${node} crawl http://localhost:3000`]);
    expect(f.stdout()).toContain(`no CI workflow written: ${node} init --ci writes one for GitHub Actions\n`);
    expect(`${f.stdout()}${f.stderr()}`).not.toContain('npx smokejumper');
  });

  it('says npx smokejumper when it does not know how it was started (control)', async () => {
    const { f } = await unInstalled();
    delete f.io.entryFile;

    expect(await startedAs(f.io)).toBe('npx smokejumper');
  });
});
