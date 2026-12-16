// `bin.ts` clears DEBUG and PWDEBUG before it loads the rest of the CLI, because Playwright reads them when it is
// imported (D276). That only works while nothing that bin.ts imports statically reaches a package.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/** The specifiers of the imports and re-exports of a source file that run when it is loaded: not `type`, not `import()`. */
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\s)(?:[\w$*{},\s]+?\s+from\s+)?(['"])([^'"\n]+)\1/gm;
/** `import('x')` and `require('x')`: loaded when the line runs, which may be later. */
const DYNAMIC_IMPORT = /\b(?:import|require)\(\s*(['"])([^'"\n]+)\1\s*\)/g;

/** The specifiers a source loads at once, and those it may load later. */
function specifiersOf(source: string): { statics: string[]; dynamics: string[] } {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return {
    statics: [...code.matchAll(STATIC_IMPORT)].map((match) => match[2]!),
    dynamics: [...code.matchAll(DYNAMIC_IMPORT)].map((match) => match[2]!),
  };
}

/** Every file and package that loading `entry` of `src/` loads, and every specifier any of them loads later. */
function loadedBy(entry: string): { files: string[]; packages: string[]; dynamics: string[] } {
  const src = new URL('../src/', import.meta.url);
  const files = new Set<string>();
  const packages = new Set<string>();
  const dynamics = new Set<string>();
  const visit = (file: URL): void => {
    const name = fileURLToPath(file).slice(fileURLToPath(src).length);
    if (files.has(name)) return;
    files.add(name);
    const found = specifiersOf(readFileSync(file, 'utf8'));
    for (const specifier of found.dynamics) dynamics.add(specifier);
    for (const specifier of found.statics) {
      if (specifier.startsWith('.')) visit(new URL(`${specifier}.ts`, file));
      else if (!specifier.startsWith('node:')) packages.add(specifier);
    }
  };
  visit(new URL(entry, src));
  return { files: [...files].sort(), packages: [...packages].sort(), dynamics: [...dynamics].sort() };
}

it('nothing that bin.ts imports statically reaches a package', () => {
  const loaded = loadedBy('bin.ts');

  expect(loaded.packages).toEqual([]);
  // the walk did follow the imports
  expect(loaded.files).toEqual(['bin.ts', 'debug-env.ts', 'first-line.ts', 'node-version.ts', 'start.ts']);
});

it('the only later load from those files is main, after the variables are cleared', () => {
  // a new `import('playwright')` here would run before or after the clear depending on where it sits: it is looked at
  expect(loadedBy('bin.ts').dynamics).toEqual(['./main']);
});

it('the walk sees the packages of a module that does load them (control)', () => {
  expect(loadedBy('main.ts').packages).toContain('commander');
});

it('the walk reads double quotes, multi-line lists, re-exports and dynamic loads, and skips type imports and comments (control)', () => {
  const found = specifiersOf(
    [
      '// import "in-a-line-comment";',
      '/* import "in-a-block-comment"; */',
      'import a from "double";',
      "import { b } from 'single';",
      'import {',
      '  c,',
      '  d,',
      '} from "multi-line";',
      'import "side-effect-only";',
      'export * from "reexport";',
      'export { e } from "reexport-named";',
      'import type { T } from "types-only";',
      'export type { U } from "types-reexported";',
      'const f = await import("dynamic");',
      "const g = require('required');",
    ].join('\n'),
  );

  expect(found.statics).toEqual(['double', 'single', 'multi-line', 'side-effect-only', 'reexport', 'reexport-named']);
  expect(found.dynamics).toEqual(['dynamic', 'required']);
});
