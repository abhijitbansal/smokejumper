// The specs folder as `summary.md` and the pull request comment name it: both are read by others (D428).
import { redactText } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import { knownSecrets } from './log/secrets';
import { scrubberFor } from './provenance/known-secrets';

/** The config a specs folder is from, and the environment its secrets can come from. */
export interface SpecsFolder {
  config: ResolvedConfig;
  env: Readonly<Record<string, string | undefined>>;
}

/**
 * The folder as a public text may name it: not at all (null) when it holds a value of `${...}`, else with the known secrets of the
 * config (the list `report.json` masks its own copy of the config with) and every secret shape out of it.
 */
export function postedSpecsDir({ config, env }: SpecsFolder): string | null {
  if (config.isSpecsDirFromEnv === true) return null;
  return redactText(scrubberFor(knownSecrets(config, env))(config.specsDir));
}
