import { resolve } from 'node:path';
import { loadSpecs, type ResolvedConfig } from '@smokejumper/spec';

/**
 * How many specs the project holds, for a next-step hint that is worth offering only when there is one. Null when they could not be
 * read: a hint is advice, so an unreadable folder offers nothing that needs a spec.
 */
export async function specCountOf(config: ResolvedConfig): Promise<number | null> {
  try {
    return (await loadSpecs(resolve(config.root, config.specsDir), config.root)).specs.length;
  } catch {
    return null;
  }
}
