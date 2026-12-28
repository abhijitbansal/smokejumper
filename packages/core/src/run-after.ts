/**
 * The work of checks once the last page is done (`CheckPlugin.afterRun`, D600), and what `run.looked` says after it. A check
 * that fails here, or says it did not look, leaves the checks of the run, so that a comparison calls none of its findings fixed.
 */
import type { AfterRunInput, CheckPlugin, PlacedFinding, RunLooked } from './types';

/** The most addresses `run.looked.unchecked` holds. */
const MAX_UNCHECKED = 500;

export interface AfterRuns {
  findings: PlacedFinding[];
  warnings: string[];
  notLooked: string[];
  unchecked: string[];
}

/** `input` is null for a run that broke off: it has pages it never recorded, so none of this work is done. */
export async function runAfterChecks(checks: readonly CheckPlugin[], input: AfterRunInput | null): Promise<AfterRuns> {
  const out: AfterRuns = { findings: [], warnings: [], notLooked: [], unchecked: [] };
  for (const check of checks) {
    if (!check.afterRun) continue;
    if (input === null) {
      out.notLooked.push(check.id);
      continue;
    }
    try {
      const result = await check.afterRun(input);
      out.findings.push(...result.findings);
      out.warnings.push(...result.warnings);
      out.unchecked.push(...(result.unchecked ?? []));
      if (result.off) out.notLooked.push(check.id);
    } catch (e) {
      out.warnings.push(`${check.id} failed once the pages were done: ${(e as Error).message.split('\n')[0]}`);
      out.notLooked.push(check.id);
    }
  }
  return out;
}

export function lookedAfter(looked: RunLooked, after: AfterRuns): RunLooked {
  const more = after.unchecked.length - MAX_UNCHECKED;
  return {
    ...looked,
    checks: looked.checks.filter((id) => !after.notLooked.includes(id)),
    ...(after.unchecked.length > 0 ? { unchecked: after.unchecked.slice(0, MAX_UNCHECKED) } : {}),
    ...(more > 0 ? { uncheckedMore: more } : {}),
  };
}
