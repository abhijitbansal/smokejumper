// Which checks a run runs (`checks.<id>.enabled`), which it leaves out, and what to say when nothing that is left can fail it.
import { defaultChecks, outsideLinksByConfig } from '@smokejumper/checks';
import type { CheckId, CheckPlugin } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';

export interface ChecksOfRun {
  checks: CheckPlugin[];
  /** The ids of the checks that the config switches off, sorted. */
  off: CheckId[];
  /** The one warning of a run that no check is left to fail; null otherwise. */
  warning: string | null;
}

const NOTHING_GATES =
  'checks: every check that can fail a run is switched off (checks.<id>.enabled), so this run fails only for a page that does not load or is redirected, and for a journey';

/** Whether a finding of the check can fail a run under this config: the advisory checks never, `a11y` only with its gate. */
function canFail(id: CheckId, config: ResolvedConfig, devServer: boolean): boolean {
  switch (id) {
    case 'overflow':
    case 'console':
    case 'failed-requests':
    case 'broken-links':
      return true;
    case 'duplicate-requests':
    case 'perf':
      return !devServer;
    case 'a11y':
      return config.checks.a11y.gate;
    default:
      return false;
  }
}

export function checksOfRun(config: ResolvedConfig, devServer: boolean): ChecksOfRun {
  // `enabled` has no default for `outside-links`: unset is not off, and `true` turns it on for a private app too (D601)
  const byConfig = config.checks['outside-links'].enabled === true;
  const checks = defaultChecks.filter((c) => config.checks[c.id].enabled !== false).map((c) => (c.id === 'outside-links' && byConfig ? outsideLinksByConfig : c));
  const off = defaultChecks.filter((c) => config.checks[c.id].enabled === false).map((c) => c.id);
  const lost = off.some((id) => canFail(id, config, devServer)) && !checks.some((c) => canFail(c.id, config, devServer));
  return { checks, off: off.sort(), warning: lost ? NOTHING_GATES : null };
}
