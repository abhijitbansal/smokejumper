/**
 * What a CI run left out, in one sentence, so that its green is not read as a full run (D611). The terminal, summary.md and
 * the page all print this one. Null for a run that is no `run --ci`, and for one that left nothing out.
 */
import type { Report } from './types';

export function ciNote(report: Report): string | null {
  const { ci, changed, looked } = report.run;
  if (ci === undefined) return null;
  const parts: string[] = [];
  if (changed !== undefined) parts.push('only the specs the change affects ran');
  const off = looked?.off ?? [];
  if (off.length > 0) parts.push(`checks switched off: ${off.join(', ')}`);
  if (ci.ai === 'off') parts.push('AI off, so no model was called');
  if (ci.ai === 'no-key') parts.push('AI is on and no model key is set, so no model was called');
  const unrun = report.summary.flows.needModel ?? 0;
  // an incomplete run (exit 3) has a line of its own that names these flows
  if (report.summary.exitCode !== 3) {
    const ambiguous = report.summary.flows.ambiguous ?? 0;
    const model = unrun - ambiguous;
    if (model > 0) parts.push(`${model} ${model === 1 ? 'flow that needs' : 'flows that need'} a model did not run`);
    if (ambiguous > 0) parts.push(`${ambiguous} ${ambiguous === 1 ? 'flow' : 'flows'} stopped by a name that several elements have did not run`);
  }
  return parts.length === 0 ? null : `CI did not run everything: ${parts.join('; ')}.`;
}
