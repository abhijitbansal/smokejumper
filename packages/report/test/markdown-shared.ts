import { findingId, type Finding, type FlowResult, type ImpactSummary, type Judgment } from '@smokejumper/core';
import { finding } from './helpers';

export const TRUNCATED = '\n\n_(truncated: the full report lists everything)_\n';

export function make(n: number, over: Partial<Finding> = {}): Finding {
  const fp = `${n}`.padStart(64, '0');
  return finding({ id: findingId(fp), fingerprint: fp, ...over });
}

export function flow(over: Partial<FlowResult> = {}): FlowResult {
  return {
    specId: 'checkout',
    route: '/checkout',
    flowId: 'place-order',
    viewport: 1440,
    status: 'passed',
    attempts: 1,
    steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }],
    modelCalls: 0,
    durationMs: 2500,
    ...over,
  };
}

export function judgment(over: Partial<Judgment> = {}): Judgment {
  return { specId: 'checkout', route: '/checkout', invariant: 'Total equals the sum', verdict: 'pass', reason: 'ok', evidence: {}, ...over };
}

export function impact(over: Partial<ImpactSummary> = {}): ImpactSummary {
  return { affected: [], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [], ...over };
}

/** The table rows (lines starting with "| ") after the header and delimiter of the first table. */
export function findingRows(md: string): string[] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith('| Level |'));
  if (start === -1) return [];
  const rows: string[] = [];
  for (let i = start + 2; i < lines.length && (lines[i] as string).startsWith('| '); i++) rows.push(lines[i] as string);
  return rows;
}
