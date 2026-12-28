import { stringify } from 'yaml';
import type { SPEC_KEY_ORDER, SpecFrontmatter, SpecReviewed, Suppression } from './schema';

function plainSuppression(s: Suppression): string | Suppression {
  return s.reason === undefined ? s.pattern : { pattern: s.pattern, reason: s.reason };
}

type PlainChecks = Record<string, Record<string, Array<string | Suppression> | boolean>>;

function plainChecks(frontmatter: SpecFrontmatter): PlainChecks {
  const checks: PlainChecks = {};
  for (const [id, cfg] of Object.entries(frontmatter.checks)) {
    if (!cfg) continue;
    const out: Record<string, Array<string | Suppression> | boolean> = {};
    for (const [kind, value] of Object.entries(cfg as Record<string, Suppression[] | boolean | undefined>)) {
      if (value === undefined) continue;
      out[kind] = Array.isArray(value) ? value.map(plainSuppression) : value;
    }
    checks[id] = out;
  }
  return checks;
}

function plainReviewed(reviewed: SpecReviewed | undefined): SpecReviewed | undefined {
  return reviewed === undefined ? undefined : { at: reviewed.at, model: reviewed.model, harness: reviewed.harness };
}

/** The keys of a spec in `SPEC_KEY_ORDER`. */
function orderedKeys(frontmatter: SpecFrontmatter): Record<(typeof SPEC_KEY_ORDER)[number], unknown> {
  return {
    route: frontmatter.route,
    url: frontmatter.url,
    purpose: frontmatter.purpose,
    summary: frontmatter.summary,
    criticality: frontmatter.criticality,
    tags: frontmatter.tags,
    auth: frontmatter.auth,
    redirectsTo: frontmatter.redirectsTo,
    viewports: frontmatter.viewports,
    colorSchemes: frontmatter.colorSchemes,
    sources: frontmatter.sources,
    flows: frontmatter.flows,
    invariants: frontmatter.invariants,
    review: frontmatter.review,
    checks: plainChecks(frontmatter),
    budgets: frontmatter.budgets,
    status: frontmatter.status,
    reviewed: plainReviewed(frontmatter.reviewed),
  };
}

export function serializeSpec(frontmatter: SpecFrontmatter, body: string): string {
  const yaml = stringify(orderedKeys(frontmatter), { lineWidth: 0 });
  const trimmed = body.trim();
  return `---\n${yaml}---\n${trimmed === '' ? '' : `\n${trimmed}\n`}`;
}

const isEmptyValue = (v: unknown): boolean =>
  v === undefined || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

/** A spec as a YAML entry value, keys in the order of serializeSpec plus `notes` last. Leaves out undefined keys, empty lists, an empty `checks` and empty notes; always writes `status`. */
export function specEntry(frontmatter: SpecFrontmatter, notes: string): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(orderedKeys(frontmatter))) {
    if (key === 'status' || !isEmptyValue(value)) entry[key] = value;
  }
  if (notes !== '') entry.notes = notes;
  return entry;
}
