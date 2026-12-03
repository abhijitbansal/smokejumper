import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SpecError, type SpecWarning } from './errors';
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
  return { specs, errors, warnings };
}
