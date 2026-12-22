import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SKILL_FILE = join(root, 'skills', 'smokejumper', 'SKILL.md');

export const QA_FILE = join(root, 'skills', 'smokejumper', 'references', 'qa-change.md');

export const PLUGIN_FILE =join(root, '.claude-plugin', 'plugin.json');

export function splitFrontmatter(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error('SKILL.md must start with a --- frontmatter block');
  return { frontmatter: parse(m[1] as string) as Record<string, unknown>, body: m[2] as string };
}

export function loadSkill(): { raw: string; frontmatter: Record<string, unknown>; body: string } {
  const raw = readFileSync(SKILL_FILE, 'utf8');
  return { raw, ...splitFrontmatter(raw) };
}

/** The QA workflow: the steps, the finding fields, the exit codes (it moved out of SKILL.md into a reference, P1 task 3). */
export const qa = (): string => readFileSync(QA_FILE, 'utf8');
