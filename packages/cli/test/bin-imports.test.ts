// `bin.ts` clears DEBUG and PWDEBUG before it loads the rest of the CLI, because Playwright reads them when it is
// imported (D276). That only works while nothing that bin.ts imports statically reaches a package.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/** The specifiers of the imports and re-exports of a source file that run when it is loaded: not `type`, not `import()`. */
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\s)(?:[\w$*{},\s]+?\s+from\s+)?'([^']+)'/gm;

/** Every file and package that loading `entry` of `src/` loads. */
function loadedBy(entry: string): { files: string[]; packages: string[] } {
  const src = new URL('../src/', import.meta.url);
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: URL): void => {
    const name = fileURLToPath(file).slice(fileURLToPath(src).length);
    if (files.has(name)) return;
    files.add(name);
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(STATIC_IMPORT)) {
      if (specifier!.startsWith('.')) visit(new URL(`${specifier}.ts`, file));
      else if (!specifier!.startsWith('node:')) packages.add(specifier!);
    }
  };
  visit(new URL(entry, src));
  return { files: [...files].sort(), packages: [...packages].sort() };
}

it('nothing that bin.ts imports statically reaches a package', () => {
  const loaded = loadedBy('bin.ts');

  expect(loaded.packages).toEqual([]);
  // the walk did follow the imports
  expect(loaded.files).toEqual(['bin.ts', 'debug-env.ts', 'first-line.ts', 'node-version.ts', 'start.ts']);
});

it('the walk sees the packages of a module that does load them (control)', () => {
  expect(loadedBy('main.ts').packages).toContain('commander');
});
