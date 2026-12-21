import { resolve } from 'node:path';
import { loadSpecs, type ResolvedConfig } from '@smokejumper/spec';

/**
 * How many specs of the project sign in with the saved sign-in `authName` (their `auth:`), for a next-step hint that is worth offering
 * only when there is one. Null when a spec could not be read (a broken file might be one that uses it) or the folder could not: a hint is
 * advice, so an unreadable project offers nothing that needs a spec.
 */
export async function specCountOf(config: ResolvedConfig, authName: string): Promise<number | null> {
  try {
    const { specs, errors } = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    return errors.length > 0 ? null : specs.filter((spec) => spec.frontmatter.auth === authName).length;
  } catch {
    return null;
  }
}
