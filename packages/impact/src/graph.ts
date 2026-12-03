import { execFileSync } from 'node:child_process';
import { type Dirent, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import ts from 'typescript';
import type { ImportGraph } from './types';

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
// Specifiers TypeScript does not resolve on its own; they are resolved as literal paths.
const ASSET_EXTENSIONS = new Set(['.css', '.scss', '.sass', '.less', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.json']);
const WALK_SKIP = new Set(['node_modules', '.next', 'dist', '.git']);

export function isCodeFile(path: string): boolean {
  return CODE_EXTENSIONS.has(extname(path).toLowerCase());
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function inNodeModules(path: string): boolean {
  return path.split(/[\\/]/).includes('node_modules');
}

function gitListFiles(root: string): string[] | null {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return out.split('\0').filter((p) => p !== '');
  } catch {
    return null;
  }
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, prefix: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!WALK_SKIP.has(entry.name)) visit(join(dir, entry.name), `${prefix}${entry.name}/`);
      } else if (entry.isFile()) {
        out.push(`${prefix}${entry.name}`);
      }
    }
  };
  visit(root, '');
  return out;
}

/**
 * Every file of the project as sorted project-relative posix paths: tracked plus untracked
 * files that git does not ignore (`git ls-files -co --exclude-standard`), or a directory walk
 * (skipping node_modules, .next, dist and .git) when the project is not in a git repository
 * or git lists nothing. Files deleted from the working tree are left out.
 */
export function listProjectFiles(projectRoot: string): string[] {
  const root = resolve(projectRoot);
  const listed = gitListFiles(root);
  const files = listed !== null && listed.length > 0 ? listed.filter((rel) => isFile(join(root, rel))) : walkFiles(root);
  return [...new Set(files)].sort();
}

const parseConfigHost: ts.ParseConfigHost = {
  useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  readDirectory: () => [], // only compilerOptions matter here; skip the `include` walk
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
};

/** Compiler options for module resolution: tsconfig.json, else jsconfig.json, else defaults. */
function loadCompilerOptions(root: string): ts.CompilerOptions {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = join(root, name);
    if (!isFile(file)) continue;
    const read = ts.readConfigFile(file, ts.sys.readFile);
    if (read.error !== undefined || typeof read.config !== 'object' || read.config === null) break;
    return forResolution(ts.parseJsonConfigFileContent(read.config, parseConfigHost, root, undefined, file).options);
  }
  return forResolution({ jsx: ts.JsxEmit.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler });
}

function forResolution(options: ts.CompilerOptions): ts.CompilerOptions {
  // JS files are part of the app even when the tsconfig does not type-check them.
  const out: ts.CompilerOptions = { ...options, allowJs: true };
  // Classic resolution finds neither index files nor packages; bundler is what Next.js does.
  if (out.moduleResolution === ts.ModuleResolutionKind.Classic) out.moduleResolution = ts.ModuleResolutionKind.Bundler;
  return out;
}

/** TypeScript's `paths` matching: an exact key first, else the wildcard key with the longest prefix. */
function matchPaths(spec: string, paths: ts.MapLike<string[]>): { targets: string[]; star: string } | null {
  if (!spec.includes('*') && Object.hasOwn(paths, spec)) return { targets: paths[spec] ?? [], star: '' };
  let best: { targets: string[]; star: string } | null = null;
  let bestPrefix = -1;
  for (const [key, targets] of Object.entries(paths)) {
    const star = key.indexOf('*');
    if (star === -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (spec.length < prefix.length + suffix.length || !spec.startsWith(prefix) || !spec.endsWith(suffix)) continue;
    if (prefix.length > bestPrefix) {
      best = { targets, star: spec.slice(prefix.length, spec.length - suffix.length) };
      bestPrefix = prefix.length;
    }
  }
  return best;
}

/** Resolves a specifier as a literal file path: relative to the importer, or through tsconfig `paths` / `baseUrl`. */
function resolveLiteral(spec: string, importer: string, options: ts.CompilerOptions, root: string): string | null {
  const candidates: string[] = [];
  if (spec.startsWith('./') || spec.startsWith('../')) {
    candidates.push(resolve(dirname(importer), spec));
  } else if (!isAbsolute(spec)) {
    if (options.paths) {
      // TS sets pathsBasePath (the directory of the config that declares `paths`) when baseUrl is absent.
      const base = options.baseUrl ?? (options as { pathsBasePath?: string }).pathsBasePath ?? root;
      const match = matchPaths(spec, options.paths);
      if (match) for (const target of match.targets) candidates.push(resolve(base, target.replace('*', match.star)));
    }
    if (options.baseUrl) candidates.push(resolve(options.baseUrl, spec));
  }
  return candidates.find((c) => !inNodeModules(c) && isFile(c)) ?? null;
}

function resolveSpecifier(
  raw: string,
  importer: string,
  options: ts.CompilerOptions,
  cache: ts.ModuleResolutionCache,
  root: string,
): string | null {
  const spec = raw.replace(/[?#].*$/, ''); // bundler queries such as ?url or ?raw
  if (spec === '') return null;
  if (ASSET_EXTENSIONS.has(extname(spec).toLowerCase())) return resolveLiteral(spec, importer, options, root);
  const resolved = ts.resolveModuleName(spec, importer, options, ts.sys, cache).resolvedModule;
  if (resolved) {
    if (resolved.isExternalLibraryImport) return null;
    const target = resolve(resolved.resolvedFileName);
    return inNodeModules(target) ? null : target;
  }
  return resolveLiteral(spec, importer, options, root);
}

/** Builds the reverse import graph of `files` (project-relative). Paths in and out are absolute. */
export function createImportGraph(projectRoot: string, files: readonly string[]): ImportGraph {
  const root = resolve(projectRoot);
  const options = loadCompilerOptions(root);
  const canonical = ts.sys.useCaseSensitiveFileNames ? (f: string) => f : (f: string) => f.toLowerCase();
  const cache = ts.createModuleResolutionCache(root, canonical, options);
  const codeFiles = files.filter(isCodeFile).map((rel) => join(root, rel));
  const importers = new Map<string, Set<string>>();

  for (const file of codeFiles) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    // readImportFiles + detectJavaScriptImports: static imports, export ... from, import(), require().
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      const target = resolveSpecifier(ref.fileName, file, options, cache, root);
      if (target === null || target === file) continue;
      let set = importers.get(target);
      if (set === undefined) importers.set(target, (set = new Set()));
      set.add(file);
    }
  }

  const known = new Set(codeFiles);
  return {
    files: codeFiles,
    has: (file) => known.has(resolve(file)) || importers.has(resolve(file)),
    importersOf: (file) => [...(importers.get(resolve(file)) ?? [])].sort(),
  };
}

/**
 * Reverse import graph of the project's code files (ts tsx js jsx mjs cjs mts cts), tracked and
 * untracked. Imports come from `ts.preProcessFile` (static, dynamic `import()`, `require`) and are
 * resolved with the project's tsconfig.json (or jsconfig.json) `paths`; CSS, image and JSON
 * specifiers are resolved as literal paths. External packages are left out.
 */
export function buildImportGraph(projectRoot: string): ImportGraph {
  return createImportGraph(projectRoot, listProjectFiles(projectRoot));
}
