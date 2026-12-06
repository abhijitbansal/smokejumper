import { stringify } from 'yaml';
import type { SpecFrontmatter, Suppression } from './schema';

function plainSuppression(s: Suppression): string | Suppression {
  return s.reason === undefined ? s.pattern : { pattern: s.pattern, reason: s.reason };
}

export function serializeSpec(frontmatter: SpecFrontmatter, body: string): string {
  const checks: Record<string, Record<string, Array<string | Suppression> | boolean>> = {};
  for (const [id, cfg] of Object.entries(frontmatter.checks)) {
    if (!cfg) continue;
    const out: Record<string, Array<string | Suppression> | boolean> = {};
    for (const [kind, value] of Object.entries(cfg as Record<string, Suppression[] | boolean | undefined>)) {
      if (value === undefined) continue;
      out[kind] = Array.isArray(value) ? value.map(plainSuppression) : value;
    }
    checks[id] = out;
  }
  const ordered = {
    route: frontmatter.route,
    url: frontmatter.url,
    purpose: frontmatter.purpose,
    auth: frontmatter.auth,
    viewports: frontmatter.viewports,
    sources: frontmatter.sources,
    flows: frontmatter.flows,
    invariants: frontmatter.invariants,
    checks,
    status: frontmatter.status,
  };
  const yaml = stringify(ordered, { lineWidth: 0 });
  const trimmed = body.trim();
  return `---\n${yaml}---\n${trimmed === '' ? '' : `\n${trimmed}\n`}`;
}
