import { execFileSync } from 'node:child_process';
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { GIT_LIMITS, guardedGit } from './git';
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
  // no git program in an absolute PATH entry: the folder walk answers, as for a folder that is no repository
  const start = guardedGit(root, ['ls-files', '-z', '-co', '--exclude-standard']);
  if (start === null) return null;
  try {
    const out = execFileSync(start.file, start.args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: GIT_LIMITS.maxBuffer,
      // a git that waits for ever (a FIFO named by the repository config) is killed: the folder walk answers instead
      timeout: GIT_LIMITS.timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: start.env,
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

const DEFAULT_OPTIONS: ts.CompilerOptions = { jsx: ts.JsxEmit.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler };
// Diagnostics of an `extends` that cannot be followed: "File '{0}' not found." and "Cannot read file '{0}'.".
const UNFOLLOWABLE_CONFIG_CODES = new Set([6053, 5083]);

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** The options of one config and the directory that config lives in (its files are the ones it owns). */
interface ConfigOptions {
  options: ts.CompilerOptions;
  dir: string;
}

/** Everything module resolution needs from the project's configs: one option set per config, the root's first. */
interface ResolutionConfig {
  optionSets: ConfigOptions[];
  errors: string[];
}

/**
 * Compiler options for module resolution: tsconfig.json, else jsconfig.json, else defaults, plus
 * the options of every config reachable through `references` (each keeps its own `paths` base, so
 * they are tried per importer, the owning config first, instead of being merged). A config that cannot be read, or an
 * `extends` or reference that cannot be followed, is reported in `errors`, never skipped silently.
 */
function loadResolutionConfig(root: string, canonical: (file: string) => string): ResolutionConfig {
  const errors: string[] = [];
  const optionSets: ConfigOptions[] = [];
  const seen = new Set<string>();

  const visit = (file: string): boolean => {
    seen.add(canonical(file));
    const label = toPosix(relative(root, file));
    if (!isFile(file)) {
      errors.push(`${label}: file not found`);
      return false;
    }
    const read = ts.readConfigFile(file, ts.sys.readFile);
    if (read.error !== undefined || typeof read.config !== 'object' || read.config === null) {
      errors.push(`${label}: ${read.error === undefined ? 'not a JSON object' : ts.flattenDiagnosticMessageText(read.error.messageText, ' ')}`);
      return false;
    }
    const parsed = ts.parseJsonConfigFileContent(read.config, parseConfigHost, dirname(file), undefined, file);
    for (const error of parsed.errors) {
      if (UNFOLLOWABLE_CONFIG_CODES.has(error.code)) errors.push(`${label}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
    }
    optionSets.push({ options: forResolution(parsed.options), dir: dirname(file) });
    const references: unknown = (read.config as { references?: unknown }).references;
    for (const ref of Array.isArray(references) ? (references as unknown[]) : []) {
      const path = typeof ref === 'object' && ref !== null ? (ref as { path?: unknown }).path : undefined;
      if (typeof path !== 'string') continue;
      const target = resolve(dirname(file), path);
      const configFile = isDirectory(target) ? join(target, 'tsconfig.json') : target;
      if (!seen.has(canonical(configFile))) visit(configFile);
    }
    return true;
  };

  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = join(root, name);
    if (!isFile(file)) continue;
    if (!visit(file) && optionSets.length === 0) optionSets.push({ options: forResolution(DEFAULT_OPTIONS), dir: root });
    return { optionSets, errors };
  }
  return { optionSets: [{ options: forResolution(DEFAULT_OPTIONS), dir: root }], errors };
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
      if (match) for (const target of match.targets) candidates.push(resolve(base, target.replace('*', () => match.star)));
    }
    if (options.baseUrl) candidates.push(resolve(options.baseUrl, spec));
  }
  return candidates.find((c) => !inNodeModules(c) && isFile(c)) ?? null;
}

/** One option set of the project's configs with its own module resolution cache. */
interface Resolver {
  options: ts.CompilerOptions;
  cache: ts.ModuleResolutionCache;
  /** Directory of the config the options come from. */
  dir: string;
}

/**
 * The resolvers to try for an importer: the configs whose directory contains it first, the nearest
 * (deepest) directory first, so an alias resolves against the config that owns the file; then the
 * remaining configs in their original order (root first) as a fallback. Equal directories keep
 * their original order.
 */
function resolversFor(resolvers: readonly Resolver[], importer: string, canonical: (file: string) => string): Resolver[] {
  const importerDir = canonical(dirname(importer));
  const owns = (resolver: Resolver): boolean => {
    const dir = canonical(resolver.dir);
    return importerDir === dir || importerDir.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
  };
  const owners = resolvers.filter(owns).sort((a, b) => b.dir.length - a.dir.length);
  return [...owners, ...resolvers.filter((resolver) => !owners.includes(resolver))];
}

/**
 * `undefined` when this option set cannot resolve the specifier; `null` when it is an external package.
 * A package is external by where its file really is, not by TypeScript's `isExternalLibraryImport`:
 * a workspace package that `node_modules` links to a folder of the project resolves to a real path
 * outside `node_modules` and keeps its edges.
 */
function resolveWith(spec: string, importer: string, { options, cache }: Resolver, root: string): string | null | undefined {
  if (ASSET_EXTENSIONS.has(extname(spec).toLowerCase())) return resolveLiteral(spec, importer, options, root) ?? undefined;
  const resolved = ts.resolveModuleName(spec, importer, options, ts.sys, cache).resolvedModule;
  if (resolved) {
    const target = resolve(resolved.resolvedFileName);
    return inNodeModules(target) ? null : target;
  }
  return resolveLiteral(spec, importer, options, root) ?? undefined;
}

/** The first option set, in the order `resolversFor` gave, that resolves the specifier wins. */
function resolveSpecifier(raw: string, importer: string, resolvers: readonly Resolver[], root: string): string | null {
  const spec = raw.replace(/[?#].*$/, ''); // bundler queries such as ?url or ?raw
  if (spec === '') return null;
  for (const resolver of resolvers) {
    const target = resolveWith(spec, importer, resolver, root);
    if (target !== undefined) return target;
  }
  return null;
}

// `export * as ns from '...'` is the one re-export form `ts.preProcessFile` does not report. The
// namespace is an identifier (`$` included) or a string (`export * as "x" from`, ES2022); the specifier is group 2.
const NAMESPACE_REEXPORT = /export\s*\*\s*as\s+(?:[\w$]+|(['"])[^'"]*\1)\s+from\s+['"]([^'"]+)['"]/g;
const STYLE_MODULE = /\.module\.(?:css|scss|sass|less)$/i;
const MDX_FILE = /\.mdx$/i;
const FENCED_CODE = /^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm;
// An ESM import where a statement starts (a line start, or after a `;`): `import X from '...'`,
// `import { a,\n b } from '...'`, `import '...'`, and the compact `import{a}from'...'`.
const MDX_IMPORT = /(?:^|;[ \t]*)import(?=[\s{*'"])\s*(?:[^'";]*?[\s}]from\s*)?(['"])([^'"\n]+)\1/gm;
// A re-export where a statement starts: `export { a as b } from '...'`, `export * from '...'`, `export * as ns from '...'`.
const MDX_EXPORT_FROM = /(?:^|;[ \t]*)export\s*(?:\*(?:\s*as\s+(?:[\w$]+|(['"])[^'"\n]*\1))?|\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\2/gm;
const NOT_A_FILE_SPECIFIER = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i; // https:, data:, //cdn...

/**
 * File specifiers of a style module: every quoted or `url()` target of an `@import` statement, the
 * quoted target of a Sass `@use` or `@forward` (the `as`, `with`, `show` and `hide` clauses are not
 * read), and the target of `composes: a b from '...'` (`from global` has no quotes and is left out).
 */
function styleSpecifiers(text: string): string[] {
  const specs: string[] = [];
  for (const statement of text.matchAll(/@(?:use|forward)\s+(['"])([^'"]+)\1/g)) specs.push(statement[2] as string);
  for (const statement of text.matchAll(/@import\s+([^;\n]+)/g)) {
    for (const quoted of (statement[1] as string).matchAll(/(['"])([^'"]+)\1|url\(\s*([^'")\s]+)\s*\)/g)) {
      specs.push((quoted[2] ?? quoted[3]) as string);
    }
  }
  for (const composes of text.matchAll(/composes\s*:[^;}]*?\bfrom\s+(['"])([^'"]+)\1/g)) specs.push(composes[2] as string);
  return specs.filter((spec) => spec !== '' && !NOT_A_FILE_SPECIFIER.test(spec));
}

/**
 * A style specifier as literal paths: as written, and for a Sass or Less import without an
 * extension (`@import 'vars'`) with the importer's extension and as an underscore partial, then
 * as a directory holding an index file (`@use './theme'` is `./theme/_index.scss`).
 */
function styleCandidates(spec: string, importer: string): string[] {
  const hasExt = ASSET_EXTENSIONS.has(extname(spec).toLowerCase());
  const ext = extname(importer);
  const withExt = hasExt ? spec : `${spec}${ext}`;
  const slash = withExt.lastIndexOf('/');
  const partial = `${withExt.slice(0, slash + 1)}_${withExt.slice(slash + 1)}`;
  return hasExt ? [withExt, partial] : [withExt, partial, `${spec}/_index${ext}`, `${spec}/index${ext}`];
}

/**
 * The specifiers an MDX file imports or re-exports. MDX has no JavaScript parser here: statements
 * starting with `import` or `export ... from` at a line start or after a `;`, outside fenced code.
 */
function mdxSpecifiers(text: string): string[] {
  const prose = text.replace(FENCED_CODE, '');
  return [
    ...[...prose.matchAll(MDX_IMPORT)].map((match) => match[2] as string),
    ...[...prose.matchAll(MDX_EXPORT_FROM)].map((match) => match[3] as string),
  ];
}

/** Resolves a style specifier: Sass and Less look next to the importer first, then `paths` and `baseUrl` apply. */
function resolveStyleSpecifier(raw: string, importer: string, resolvers: readonly Resolver[], root: string): string | null {
  const spec = raw.replace(/[?#].*$/, '');
  for (const candidate of styleCandidates(spec, importer)) {
    const local = candidate.startsWith('./') || candidate.startsWith('../') ? candidate : `./${candidate}`;
    for (const path of [local, candidate]) {
      for (const { options } of resolvers) {
        const target = resolveLiteral(path, importer, options, root);
        if (target !== null) return target;
      }
    }
  }
  return null;
}

export interface ImportGraphOptions {
  /** Whether `./Header` and `./header` are two files. Defaults to the file system's rule (`ts.sys.useCaseSensitiveFileNames`). */
  caseSensitive?: boolean;
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The resolvers that own an importer, in order; importers of one directory share an owner order. */
function resolverLookup(allResolvers: readonly Resolver[], canonical: (f: string) => string): (importer: string) => Resolver[] {
  const resolversByDir = new Map<string, Resolver[]>();
  return (importer) => {
    const key = canonical(dirname(importer));
    let ordered = resolversByDir.get(key);
    if (ordered === undefined) resolversByDir.set(key, (ordered = resolversFor(allResolvers, importer, canonical)));
    return ordered;
  };
}

/** The reverse edges (target to its importers), recorded by `addEdge`. */
function edgeCollector(root: string, canonical: (f: string) => string) {
  const importers = new Map<string, Set<string>>();
  // TypeScript reports a file reached through a symlink by its real path; callers ask by the root as given.
  const realRoot = realpathOrSelf(root);
  const underRoot = (path: string): string => {
    const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
    return realRoot !== root && canonical(path).startsWith(canonical(prefix)) ? join(root, path.slice(prefix.length)) : path;
  };
  const addEdge = (found: string | null, importer: string): void => {
    const target = found === null ? null : underRoot(found);
    if (target === null || canonical(target) === canonical(importer)) return;
    const key = canonical(target);
    let set = importers.get(key);
    if (set === undefined) importers.set(key, (set = new Set()));
    set.add(importer);
  };
  return { importers, addEdge };
}

/** Builds the reverse import graph of `files` (project-relative). Paths in and out are absolute. */
export function createImportGraph(projectRoot: string, files: readonly string[], options: ImportGraphOptions = {}): ImportGraph {
  const root = resolve(projectRoot);
  // On a case-insensitive file system `./Header` and `./header` are one file: every key is canonical.
  const caseSensitive = options.caseSensitive ?? ts.sys.useCaseSensitiveFileNames;
  const canonical = caseSensitive ? (f: string) => f : (f: string) => f.toLowerCase();
  const config = loadResolutionConfig(root, canonical);
  const allResolvers = config.optionSets.map(({ options, dir }) => ({
    options,
    dir,
    cache: ts.createModuleResolutionCache(root, canonical, options),
  }));
  const resolvers = resolverLookup(allResolvers, canonical);
  const codeFiles = files.filter(isCodeFile).map((rel) => join(root, rel));
  const mdxFiles = files.filter((rel) => MDX_FILE.test(rel)).map((rel) => join(root, rel));
  const styleModules = files.filter((rel) => STYLE_MODULE.test(rel)).map((rel) => join(root, rel));
  const { importers, addEdge } = edgeCollector(root, canonical);

  for (const file of codeFiles) {
    const text = readText(file);
    if (text === null) continue;
    // readImportFiles + detectJavaScriptImports: static imports, export ... from, import(), require().
    const specs = ts.preProcessFile(text, true, true).importedFiles.map((ref) => ref.fileName);
    for (const match of text.matchAll(NAMESPACE_REEXPORT)) specs.push(match[2] as string);
    for (const spec of specs) addEdge(resolveSpecifier(spec, file, resolvers(file), root), file);
  }
  // An MDX file imports components and data like a code file does, so a change to them reaches the MDX page.
  for (const file of mdxFiles) {
    const text = readText(file);
    if (text === null) continue;
    for (const spec of mdxSpecifiers(text)) addEdge(resolveSpecifier(spec, file, resolvers(file), root), file);
  }
  // A CSS module's own imports and composes make it an importer, so a change reaches the code that imports the module.
  for (const file of styleModules) {
    const text = readText(file);
    if (text === null) continue;
    for (const spec of styleSpecifiers(text)) addEdge(resolveStyleSpecifier(spec, file, resolvers(file), root), file);
  }

  const known = new Set([...codeFiles, ...mdxFiles].map(canonical));
  return {
    files: codeFiles,
    has: (file) => known.has(canonical(resolve(file))) || importers.has(canonical(resolve(file))),
    importersOf: (file) => [...(importers.get(canonical(resolve(file))) ?? [])].sort(),
    configErrors: config.errors,
  };
}

/**
 * Reverse import graph of the project's code files (ts tsx js jsx mjs cjs mts cts), tracked and
 * untracked. Imports come from `ts.preProcessFile` (static, dynamic `import()`, `require`) plus
 * `export * as ns from`, and are resolved with the project's tsconfig.json (or jsconfig.json)
 * `paths` and those of its `references`; CSS, image and JSON specifiers are resolved as literal
 * paths. CSS modules import what they `@import`, `@use`, `@forward` or `composes ... from`, and
 * `.mdx` files what their top-level `import` and `export ... from` statements name (read with a
 * regex, fenced code skipped). Keys are case-folded on a case-insensitive file system. A package
 * whose file lies in `node_modules` is left out; a workspace package linked into `node_modules`
 * from a folder of the project is followed. Configs that could not be read are listed in `configErrors`.
 */
export function buildImportGraph(projectRoot: string): ImportGraph {
  return createImportGraph(projectRoot, listProjectFiles(projectRoot));
}
