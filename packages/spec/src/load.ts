import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ConfigError, SpecError, type SpecWarning } from './errors';
import { parseSpec, toPosix } from './parse';
import type { Spec } from './schema';
import { readSpecFile } from './spec-file';
import { parseSpecsYaml, yamlSpecIds } from './yaml-specs';

const SPEC_FILE = /\.(md|ya?ml)$/;
const isYamlFile = (name: string): boolean => /\.ya?ml$/.test(name);

export async function loadSpecs(
  dir: string,
  root: string,
): Promise<{ specs: Spec[]; errors: SpecError[]; warnings: SpecWarning[] }> {
  const specs: Spec[] = [];
  const errors: SpecError[] = [];
  const warnings: SpecWarning[] = [];
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => SPEC_FILE.test(n)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { specs, errors, warnings };
    throw e;
  }
  for (const name of names) {
    const file = join(dir, name);
    try {
      const read = await readSpecFile(file);
      if ('refused' in read) {
        errors.push(new SpecError(read.refused, { file: toPosix(relative(root, file)) }));
        continue;
      }
      const { text } = read;
      if (isYamlFile(name)) {
        const parsed = parseSpecsYaml(text, file, root);
        specs.push(...parsed.specs);
        errors.push(...parsed.errors);
        warnings.push(...parsed.warnings);
      } else {
        const parsed = parseSpec(text, file, root);
        specs.push(parsed.spec);
        warnings.push(...parsed.warnings);
      }
    } catch (e) {
      if (e instanceof SpecError) errors.push(e);
      else throw e;
    }
  }
  assertNoDuplicateIds(specs);
  assertNoDuplicateTargets(specs);
  return { specs, errors, warnings };
}

/**
 * Every id the folder holds: the stem of each .md file and each top-level key of each .yaml/.yml file, invalid
 * specs included. A YAML file that is not a mapping (or not YAML) holds none. A missing folder is empty.
 */
export async function listSpecIds(dir: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => SPEC_FILE.test(n));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ids;
    throw e;
  }
  for (const name of names) {
    if (!isYamlFile(name)) {
      ids.add(name.replace(/\.md$/, ''));
      continue;
    }
    const read = await readSpecFile(join(dir, name));
    for (const id of 'refused' in read ? [] : yamlSpecIds(read.text)) ids.add(id);
  }
  return ids;
}

/** Where a spec is defined:its file, and for a YAML entry the line of its id. */
function locationOf(spec: Spec): string {
  return spec.line === undefined ? spec.relFile : `${spec.relFile}:${spec.line}`;
}

/**
 * An id is the key of everything a run records (pages, findings, baselines, `--spec`), so two specs with one id,
 * in any files of either kind, are a config error naming both places.
 */
function assertNoDuplicateIds(specs: Spec[]): void {
  const seen = new Map<string, Spec>();
  for (const spec of specs) {
    const first = seen.get(spec.id);
    if (first) {
      throw new ConfigError(
        `spec id "${spec.id}" is defined twice: ${locationOf(first)} and ${locationOf(spec)}; rename one of them`,
      );
    }
    seen.set(spec.id, spec);
  }
}

/**
 * The page a path or url names, in one written form: no fragment, no trailing slash (except for `/`), no empty
 * query, and the query pairs sorted. Paths stay case-sensitive and different query values stay different (D210).
 */
function pageOf(target: string): string {
  const hash = target.indexOf('#');
  const noFragment = hash === -1 ? target : target.slice(0, hash);
  const mark = noFragment.indexOf('?');
  const path = mark === -1 ? noFragment : noFragment.slice(0, mark);
  const pairs = (mark === -1 ? '' : noFragment.slice(mark + 1)).split('&').filter((pair) => pair !== '').sort();
  const bare = path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
  return pairs.length === 0 ? bare : `${bare}?${pairs.join('&')}`;
}

/**
 * Two specs with the same route and the same page (`url`, else `route`, in one written form: `pageOf`) would
 * test one page twice and merge their findings under one fingerprint, so it is a config error naming both files.
 * The route stays in the key as written: two routes at one url have different fingerprints and do not merge.
 */
function assertNoDuplicateTargets(specs: Spec[]): void {
  const seen = new Map<string, Spec>();
  for (const spec of specs) {
    const { route, url } = spec.frontmatter;
    const target = url ?? route;
    const key = JSON.stringify([route, pageOf(target)]);
    const first = seen.get(key);
    if (first) {
      throw new ConfigError(
        `${locationOf(first)} and ${locationOf(spec)} both target route ${route} at ${target}; give one of them a different url or remove it`,
      );
    }
    seen.set(key, spec);
  }
}
