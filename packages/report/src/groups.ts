import type { Finding, Severity } from '@smokejumper/core';

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/**
 * The findings that share one `groupKey`: one fix, shown as one row. The report keeps every finding;
 * only the readable formats merge them.
 */
export interface FindingGroup {
  /** The member that stands for the row: the first in report order (gating first, then severity). */
  first: Finding;
  members: Finding[];
  /** Distinct routes, in report order. */
  routes: string[];
  gating: boolean;
  /** `new` when any member is new, else `baseline` when any is, else `suppressed`. */
  status: Finding['status'];
  severity: Severity;
  viewports: number[];
}

function statusOf(members: readonly Finding[]): Finding['status'] {
  if (members.some((m) => m.status === 'new')) return 'new';
  return members.some((m) => m.status === 'baseline') ? 'baseline' : 'suppressed';
}

/**
 * Groups findings by `groupKey`, in the order each group first appears. A finding without a
 * `groupKey` (a report written before it existed) is a group of its own.
 */
export function groupFindings(findings: readonly Finding[]): FindingGroup[] {
  const byKey = new Map<string, Finding[]>();
  findings.forEach((f, index) => {
    const key = f.groupKey ?? `none:${index}`;
    const list = byKey.get(key);
    if (list) list.push(f);
    else byKey.set(key, [f]);
  });
  return [...byKey.values()].map((members): FindingGroup => {
    const first = members[0] as Finding;
    return {
      first,
      members,
      routes: [...new Set(members.map((m) => m.route))],
      gating: members.some((m) => m.gating),
      status: statusOf(members),
      severity: members.reduce<Severity>((best, m) => (SEVERITY_RANK[m.severity] < SEVERITY_RANK[best] ? m.severity : best), first.severity),
      viewports: [...new Set(members.flatMap((m) => m.viewports))].sort((a, b) => a - b),
    };
  });
}

/** The members on `route`, one for each element they name; a finding that names no element stands for itself. */
export function elementsOn(members: readonly Finding[], route: string): Finding[] {
  const byElement = new Map<string, Finding>();
  for (const m of members) {
    const element = m.selector ?? m.id;
    if (m.route === route && !byElement.has(element)) byElement.set(element, m);
  }
  return [...byElement.values()];
}

/** `seen on N routes` for a row that more than one route shows, else null. */
export function seenOn(group: FindingGroup): string | null {
  return group.routes.length > 1 ? `seen on ${group.routes.length} routes` : null;
}
