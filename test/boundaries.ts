import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface PackageInfo {
  name: string;
  deps: string[];
  imports: string[];
}

export const CLI_NAME = 'smokejumper';
const LIBS = ['spec', 'core', 'checks', 'ai', 'impact', 'report'].map((n) => `@smokejumper/${n}`);

export const ALLOWED_EDGES: Record<string, string[]> = {
  '@smokejumper/spec': [],
  '@smokejumper/core': ['@smokejumper/spec'],
  '@smokejumper/checks': ['@smokejumper/core', '@smokejumper/spec'],
  '@smokejumper/ai': ['@smokejumper/core', '@smokejumper/spec'],
  '@smokejumper/impact': ['@smokejumper/spec'],
  '@smokejumper/report': ['@smokejumper/core'],
  [CLI_NAME]: LIBS,
  'buggy-shop': [CLI_NAME],
  'held-out-vite': [CLI_NAME],
};

export function checkBoundaries(
  packages: PackageInfo[],
  allowed: Record<string, string[]> = ALLOWED_EDGES,
): string[] {
  const violations: string[] = [];
  const workspaceNames = new Set(packages.map((p) => p.name));
  const isInternal = (dep: string) => workspaceNames.has(dep);
  for (const pkg of packages) {
    const ok = allowed[pkg.name];
    if (!ok) {
      violations.push(`${pkg.name}: package is not in the allowed graph`);
      continue;
    }
    for (const dep of new Set(pkg.deps.filter(isInternal))) {
      if (!ok.includes(dep)) violations.push(`${pkg.name} must not depend on ${dep}`);
    }
    for (const imp of new Set(pkg.imports.filter(isInternal))) {
      if (!ok.includes(imp)) {
        violations.push(`${pkg.name} must not import ${imp}`);
      } else if (!pkg.deps.includes(imp)) {
        violations.push(`${pkg.name} imports ${imp} without declaring it as a dependency`);
      }
    }
  }
  return violations;
}

const IMPORT_RE = /(?:from\s*|import\s*\(\s*|import\s+)['"](@smokejumper\/[a-z-]+|smokejumper)(?:\/[^'"]*)?['"]/g;

export function scanImports(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(IMPORT_RE)) found.add(m[1] as string);
  return [...found];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry)) out.push(full);
  }
  return out;
}

export function collectWorkspace(root: string): PackageInfo[] {
  const result: PackageInfo[] = [];
  for (const group of ['packages', 'fixtures']) {
    const groupDir = join(root, group);
    for (const dirName of readdirSync(groupDir)) {
      const pkgDir = join(groupDir, dirName);
      let manifest: Record<string, Record<string, string> | string>;
      try {
        manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
      } catch {
        continue;
      }
      const deps = Object.keys({
        ...(manifest.dependencies as Record<string, string> | undefined),
        ...(manifest.devDependencies as Record<string, string> | undefined),
        ...(manifest.peerDependencies as Record<string, string> | undefined),
      });
      const srcDirs = group === 'packages' ? ['src'] : ['app', 'lib', 'src', 'smokejumper.config.ts', 'vite.config.js', 'vite.config.ts', 'next.config.ts'];
      const imports = new Set<string>();
      for (const sub of srcDirs) {
        const target = join(pkgDir, sub);
        let files: string[];
        try {
          files = statSync(target).isDirectory() ? walk(target) : [target];
        } catch {
          continue;
        }
        for (const file of files) {
          for (const imp of scanImports(readFileSync(file, 'utf8'))) imports.add(imp);
        }
      }
      imports.delete(manifest.name as string);
      result.push({ name: manifest.name as string, deps, imports: [...imports] });
    }
  }
  return result;
}
