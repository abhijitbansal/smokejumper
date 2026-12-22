import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { expect } from 'vitest';
import type { ImpactResult } from '../src/index';
import { writeFile } from './helpers';

export const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'next-app');
export const ALL = ['about', 'blog-slug', 'cart', 'index', 'products', 'products-id'];
export const SPECS_DIR = 'smokejumper/specs';
export const CACHE_DIR = '.smokejumper/cache';

export type Rule = ImpactResult['escalations'][number]['rule'];

export interface Expected {
  affected: string[];
  escalated: boolean;
  /** Every escalation carries this rule. */
  rule?: Rule;
  newRoutes?: string[];
  ignored?: string[];
  warning?: RegExp;
  /** No warning matches this. */
  noWarning?: RegExp;
  reason?: Record<string, string[]>;
  /** Some escalation has exactly this detail. */
  detail?: string;
}

export interface GoldenCase {
  name: string;
  /** Committed on top of the base before the edit; the setup commit becomes the case's base. */
  setup?: (repo: string) => void;
  edit: (repo: string) => void;
  /** Commit the edit (default); false leaves it in the working tree. */
  commit?: boolean;
  base?: string;
  framework?: string;
  ignore?: string[];
  global?: string[];
  specs?: (base: Spec[], repo: string) => Spec[];
  expected: Expected;
}

export function append(repo: string, rel: string, text = '\n// edited\n'): void {
  writeFile(repo, rel, readFileSync(join(repo, rel), 'utf8') + text);
}

export function replaceIn(repo: string, rel: string, from: string, to: string): void {
  const text = readFileSync(join(repo, rel), 'utf8');
  if (!text.includes(from)) throw new Error(`${rel} does not contain ${from}`);
  writeFile(repo, rel, text.replace(from, to));
}

export function extraSpec(repo: string, id: string, route: string, sources: string[] = [], url?: string): Spec {
  const file = join(repo, SPECS_DIR, `${id}.md`);
  const globs = sources.length > 0 ? `sources:\n${sources.map((g) => `  - "${g}"\n`).join('')}` : '';
  const visit = url === undefined ? '' : `url: ${url}\n`;
  return parseSpec(`---\nroute: ${route}\n${visit}purpose: Extra spec for a test.\n${globs}status: approved\n---\n`, file, repo).spec;
}

export const without = (...ids: string[]) => (base: Spec[]) => base.filter((spec) => !ids.includes(spec.id));

export const PAGE = "export default function Page() {\n  return <h1>Deals</h1>;\n}\n";
export const CALLOUT = 'export default function Callout() {\n  return <aside>note</aside>;\n}\n';

export interface SiteCase {
  name: string;
  /** Committed on top of the base before the edit; the setup commit becomes the case's base. */
  setup?: (repo: string) => void;
  edit: (repo: string) => void;
  /** The `impact.ignore` globs of the config. */
  ignore?: string[];
  expected: Expected;
}

/** The rows of the case table, one per `check` of this test file. */
export const rows: string[] = [];

/** SJ_GOLDEN_TABLE=<file> writes the case table (case, expected, result) as Markdown rows; `suffix` keeps one test file from overwriting another's. */
export function writeGoldenTable(suffix = ''): void {
  const out = process.env.SJ_GOLDEN_TABLE;
  if (out) writeFileSync(out + suffix, rows.join('\n') + '\n');
}

export function summary(r: Pick<ImpactResult, 'affected' | 'escalated' | 'escalations' | 'newRoutes'>): string {
  const rules = [...new Set(r.escalations.map((e) => e.rule))].join('+');
  const affected = r.escalated ? `all (${r.affected.length})` : `[${r.affected.join(', ')}]`;
  return `${affected}${r.escalated ? `, escalated ${rules}` : ''}${r.newRoutes.length ? `, newRoutes [${r.newRoutes.join(', ')}]` : ''}`;
}

export function check(name: string, result: ImpactResult, expected: Expected): void {
  rows.push(
    `| ${name} | ${summary({ affected: expected.affected, escalated: expected.escalated, escalations: expected.rule ? [{ file: '', rule: expected.rule, detail: '' }] : [], newRoutes: expected.newRoutes ?? [] })} | ${summary(result)} |`,
  );
  expect(result.affected).toEqual(expected.affected);
  expect(result.escalated).toBe(expected.escalated);
  if (expected.escalated) {
    expect(result.escalations.length).toBeGreaterThan(0);
    if (expected.rule) expect(result.escalations.map((e) => e.rule)).toEqual(result.escalations.map(() => expected.rule));
  } else {
    expect(result.escalations).toEqual([]);
  }
  if (expected.newRoutes) expect(result.newRoutes).toEqual(expected.newRoutes);
  if (expected.ignored) expect(result.ignoredFiles).toEqual(expected.ignored);
  if (expected.warning) expect(result.warnings.some((w) => expected.warning!.test(w))).toBe(true);
  if (expected.noWarning) expect(result.warnings.filter((w) => expected.noWarning!.test(w))).toEqual([]);
  if (expected.reason) expect(result.reason).toEqual(expected.reason);
  if (expected.detail) expect(result.escalations.map((e) => e.detail)).toContain(expected.detail);
}
