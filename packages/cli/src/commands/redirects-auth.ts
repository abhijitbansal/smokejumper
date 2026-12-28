import { sayingWhy, shownName, SIGNED_OUT, type Spec } from '@smokejumper/spec';

/**
 * What is wrong with the sign-ins that `redirectsTo` of a spec names (D571), or null: each is a key of the config's `auth`,
 * or `none`. A name that is neither would match no visit, and the redirect the spec writes would never be looked for.
 */
export function redirectsAuthProblem(spec: Spec, authNames: readonly string[]): string | null {
  const { redirectsTo } = spec.frontmatter;
  if (typeof redirectsTo !== 'object') return null;
  const unknown = Object.keys(redirectsTo).find((name) => name !== SIGNED_OUT && !authNames.includes(name));
  if (unknown === undefined) return null;
  return sayingWhy(`${spec.relFile} names "${unknown}" in redirectsTo, which is not in config.auth. Accepted names: ${[...authNames.map(shownName), SIGNED_OUT].join(', ')}`);
}
