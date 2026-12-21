// The home folder of the user is written as `~` in the free text of a report only where it stands as a path of its own (F11): not
// after a path, name or host character, and followed by a slash or the end of the name. A home such as `/app` or `/root` (usual in
// containers) is also a word in addresses, branch names and paths, and an address of the run is never scrubbed of it.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport } from '../src/commands/shared';
import { scrubberFor } from '../src/provenance/known-secrets';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

describe('the home folder in a stored text', () => {
  it.each([
    ['/app', '/app', '~'],
    ['/app', '/app/specs/*', '~/specs/*'],
    ['/app', 'https://example.com/app', 'https://example.com/app'],
    ['/app', 'https://app.test/x', 'https://app.test/x'],
    ['/app', '/srv/app/x', '/srv/app/x'],
    ['/app', '/apple/x', '/apple/x'],
    ['/root', '/root/.ssh/id', '~/.ssh/id'],
    ['/root', 'apps/root/page.tsx', 'apps/root/page.tsx'],
    ['/root', 'feat/root/menu', 'feat/root/menu'],
    ['/root', 'root', 'root'],
    ['/home/me', '/home/me/a', '~/a'],
    ['/home/me', '/home/me', '~'],
    ['/home/me', '/home/me.bak/x', '/home/me.bak/x'],
    ['/home/me', '/home/me2/x', '/home/me2/x'],
    ['/home/me', 'sub/home/me/x', 'sub/home/me/x'],
    ['/home/me', 'https://h.test/home/me/x', 'https://h.test/home/me/x'],
    ['/home/me', '--spec=/home/me/specs', '--spec=~/specs'],
    ['/home/me', '/home/me/src/**, /home/me/lib/**', '~/src/**, ~/lib/**'],
    ['/home/me', '/work:/home/me/bin:/home/me/lib', '/work:~/bin:~/lib'],
    ['/home/me', '"/home/me/a" "/home/me/b"', '"~/a" "~/b"'],
    ['/home/me', '**/home/me/x/*.png', '**~/x/*.png'],
    ['/home/me/', '/home/me/a', '~/a'],
    ['C:\\Users\\Alice', 'C:\\Users\\Alice\\proj\\specs', '~\\proj\\specs'],
    ['C:\\Users\\Alice', 'C:/Users/Alice/proj', '~/proj'],
    ['C:\\Users\\Alice', 'xC:\\Users\\Alice\\proj', 'xC:\\Users\\Alice\\proj'],
    ['C:\\Users\\Alice', 'C:\\Users\\Alice2\\proj', 'C:\\Users\\Alice2\\proj'],
    // R11: the forms in which an absolute path still stands as a path of its own
    ['/Users/alice', 'file:///Users/alice/app', 'file://~/app'],
    ['/Users/alice', 'FILE:///Users/alice/app', 'FILE://~/app'],
    ['/Users/alice', '../../Users/alice/app', '../..~/app'],
    ['/Users/alice', './../Users/alice/app', './..~/app'],
    ['C:\\Users\\Alice', 'file:///C:/Users/Alice/proj', 'file:///~/proj'],
    ['/Users/alice', '--spec=../../Users/alice/p/a.md', '--spec=../..~/p/a.md'],
    ['/Users/alice', '//Users/alice/app', '/~/app'],
    ['/Users/alice', '-c/Users/alice/app', '-c~/app'],
    ['/Users/alice', 'run -I/Users/alice/inc', 'run -I~/inc'],
    ['/Users/alice', '@/Users/alice/app', '@~/app'],
    ['/Users/alice', 'x @/Users/alice/app', 'x @~/app'],
    // S4: a Vite dev server serves a file outside its root as /@fs/<absolute path>, which names the home folder in a request log
    ['/Users/alice', 'http://localhost:5173/@fs/Users/alice/project/a.ts', 'http://localhost:5173/@fs~/project/a.ts'],
    ['/Users/alice', 'http://localhost:5173/@fs/Users/alice/project/a.ts?import&t=1', 'http://localhost:5173/@fs~/project/a.ts?import&t=1'],
    ['C:\\Users\\Alice', 'http://localhost:5173/@fs/C:/Users/Alice/proj/a.ts', 'http://localhost:5173/@fs/~/proj/a.ts'],
    ['/app', 'http://localhost:5173/@fs/app/src/a.ts', 'http://localhost:5173/@fs~/src/a.ts'],
    // R11: and the forms in which it does not
    ['/Users/alice', 'http://localhost:5173/@fsx/Users/alice/a.ts', 'http://localhost:5173/@fsx/Users/alice/a.ts'],
    ['/Users/alice', 'http://localhost:5173/x@fs/Users/alice/a.ts', 'http://localhost:5173/x@fs/Users/alice/a.ts'],
    // a home of one part (a container) is an ordinary folder name after `..`, an import alias or a flag
    ['/app', '../app/specs/a.md', '../app/specs/a.md'],
    ['/root', '../../root/x', '../../root/x'],
    ['/app', '@/app/x', '@/app/x'],
    ['/app', '//app/x', '//app/x'],
    ['/app', 'file:///app/x', 'file://~/x'],
    ['/Users/alice', 'https://example.com/Users/alice/app', 'https://example.com/Users/alice/app'],
    ['/app', 'https://app/x', 'https://app/x'],
    ['/app', 'http://localhost:3000//app', 'http://localhost:3000//app'],
    ['/root', 'a/b..c/root/x', 'a/b..c/root/x'],
    ['/root', 'feat-c/root/x', 'feat-c/root/x'],
    ['/root', 'me@/root/x', 'me@/root/x'],
    ['/root', 'sub/../root/x', 'sub/../root/x'],
    // R11: the end of the name counts letters and digits of any script
    ['/Users/al', '/Users/alé/app', '/Users/alé/app'],
    ['/Users/al', '/Users/al中/app', '/Users/al中/app'],
    ['/Users/al', '/Users/al٣/app', '/Users/al٣/app'],
    ['/Users/al', '/Users/al/app', '~/app'],
    ['/Users/al', '/Users/al é', '~ é'],
  ])('with the home %s, %s is stored as %s', (home, text, stored) => {
    expect(scrubberFor([], [home])(text)).toBe(stored);
  });

  it('writes the home folders of two homes, the longer one first', () => {
    const scrub = scrubberFor([], ['/home', '/home/me']);

    expect(scrub('/home/me/a /home/other/b')).toBe('~/a ~/other/b');
  });
});

describe('run.baseURL', () => {
  async function storedBaseUrl(home: string, baseURL: string): Promise<string> {
    const dir = await makeTempDir('sj-home-scrub-');
    const f = fakeIo(dir, { PATH: process.env.PATH, HOME: home });
    const config = resolveConfig({ baseURL }, dir, null);
    const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [], warnings: [] };
    const { report } = await buildRunReport(
      { io: f.io, opts: {}, config, mode: 'run', baseURL, reachableURL: baseURL, specs: [], targets: [], changed: { base: 'main', impact } },
      { useBaseline: false },
    );
    return report.run.baseURL;
  }

  it.each([
    ['/app', 'https://example.com/app'],
    ['/root', 'http://localhost:3000/root'],
    ['/home/me', 'http://localhost:3000/home/me/x'],
    ['/home/me', 'http://localhost:3000/a,/home/me/x'],
  ])('is not changed by the home folder %s: %s', async (home, baseURL) => {
    expect(await storedBaseUrl(home, baseURL)).toBe(baseURL);
  });
});
