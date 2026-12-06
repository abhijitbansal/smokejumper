import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigError, SpecError, type SpecWarning } from './errors';
import { parseSpec } from './parse';
import type { Spec } from './schema';

export async function loadSpecs(
  dir: string,
  root: string,
): Promise<{ specs: Spec[]; errors: SpecError[]; warnings: SpecWarning[] }> {
  const specs: Spec[] = [];
  const errors: SpecError[] = [];
  const warnings: SpecWarning[] = [];
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.md')).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { specs, errors, warnings };
    throw e;
  }
  for (const name of names) {
    const file = join(dir, name);
    try {
      const parsed = parseSpec(await readFile(file, 'utf8'), file, root);
      specs.push(parsed.spec);
      warnings.push(...parsed.warnings);
    } catch (e) {
      if (e instanceof SpecError) errors.push(e);
      else throw e;
    }
  }
  assertNoDuplicateTargets(specs);
  return { specs, errors, warnings };
}

/**
 * Two specs with the same route and the same resolved url (`url`, else `route`) would test one page
 * twice and merge their findings under one fingerprint, so it is a config error naming both files.
 */
function assertNoDuplicateTargets(specs: Spec[]): void {
  const seen = new Map<string, Spec>();
  for (const spec of specs) {
    const { route, url } = spec.frontmatter;
    const target = url ?? route;
    const key = JSON.stringify([route, target]);
    const first = seen.get(key);
    if (first) {
      throw new ConfigError(
        `${first.relFile} and ${spec.relFile} both target route ${route} at ${target}; give one of them a different url or remove it`,
      );
    }
    seen.set(key, spec);
  }
}
