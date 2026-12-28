import { basename, relative, resolve, sep } from 'node:path';
import {
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Node,
} from 'yaml';
import { SpecError, type SpecWarning } from './errors';
import {
  isBlanketGlob,
  isBlanketSelector,
  parseRequestPattern,
  perfPatternProblem,
  securityPatternProblem,
  outsideLinksPatternProblem,
  pageBasicsPatternProblem,
  textPatternProblem,
  BLANKET_REASON,
} from './patterns';
import { BUDGET_KEYS } from './perf';
import { isDynamicRoute } from './routes';
import {
  CHECK_ID_LIST,
  CHECK_KEYS,
  CHECK_OPTION_KEYS,
  FLOW_KEYS,
  FrontmatterSchema,
  FRONTMATTER_KEYS,
  REVIEWED_KEYS,
  SUPPRESSION_KEYS,
  type ChecksConfig,
  type Spec,
  type SpecFrontmatter,
  type Suppression,
} from './schema';

export function toPosix(p: string): string {
  return sep === '/' ? p : p.split(sep).join('/');
}

function splitFrontmatter(text: string, file: string): { yaml: string; body: string } {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trimEnd() !== '---') {
    throw new SpecError('a spec must start with a "---" frontmatter line', { file, line: 1 });
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (close === -1) {
    throw new SpecError('frontmatter is not closed: add a "---" line after the last key', { file, line: 1 });
  }
  return { yaml: lines.slice(1, close).join('\n') + '\n', body: lines.slice(close + 1).join('\n') };
}

/**
 * Records the 1-based file line of every key and list item under `node`, keyed by dotted path. `offset` is the number
 * of file lines before the yaml text: 1 for a `.md` frontmatter (the `---` line), 0 for a whole YAML file.
 */
export function collectLines(
  node: unknown,
  path: string,
  lc: LineCounter,
  out: Record<string, number>,
  offset: number,
): void {
  const lineOf = (n: Node | null | undefined): number | undefined => {
    const start = n?.range?.[0];
    return start === undefined ? undefined : lc.linePos(start).line + offset;
  };
  if (isMap(node)) {
    for (const pair of node.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      const p = path === '' ? key : `${path}.${key}`;
      const line = lineOf(pair.key as Node);
      if (line !== undefined) out[p] = line;
      collectLines(pair.value, p, lc, out, offset);
    }
  } else if (isSeq(node)) {
    node.items.forEach((item, i) => {
      const p = path === '' ? String(i) : `${path}.${i}`;
      const line = lineOf(item as Node);
      if (line !== undefined) out[p] = line;
      collectLines(item, p, lc, out, offset);
    });
  }
}

function lineFor(lines: Record<string, number>, path: string, fallback = 1): number {
  let p = path;
  for (;;) {
    const line = lines[p];
    if (line !== undefined) return line;
    const cut = p.lastIndexOf('.');
    if (cut === -1) return fallback;
    p = p.slice(0, cut);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A setting of the config that someone may write in a spec file: what to say beside the accepted keys. */
const CONFIG_KEY_HINTS: Record<string, string> = {
  'checks.a11y.gate': ' (checks.a11y.gate is a setting of smokejumper.config.yaml, for every spec)',
};

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  accepted: readonly string[],
  path: string,
  where: string,
  fail: (message: string, path: string) => never,
): void {
  for (const key of Object.keys(obj)) {
    if (!accepted.includes(key)) {
      const at = path === '' ? key : `${path}.${key}`;
      fail(`unknown key "${key}" in ${where}; accepted keys: ${accepted.join(', ')}${CONFIG_KEY_HINTS[at] ?? ''}`, at);
    }
  }
}

function checkUnknownKeys(
  data: unknown,
  acceptedKeys: readonly string[],
  where: string,
  fail: (message: string, path: string) => never,
): void {
  if (!isPlainObject(data)) return;
  rejectUnknownKeys(data, acceptedKeys, '', where, fail);
  if (Array.isArray(data.flows)) {
    data.flows.forEach((flow, i) => {
      if (isPlainObject(flow)) rejectUnknownKeys(flow, FLOW_KEYS, `flows.${i}`, 'a flow', fail);
    });
  }
  if (isPlainObject(data.budgets)) rejectUnknownKeys(data.budgets, BUDGET_KEYS, 'budgets', 'budgets', fail);
  if (isPlainObject(data.reviewed)) rejectUnknownKeys(data.reviewed, REVIEWED_KEYS, 'reviewed', 'reviewed', fail);
  if (isPlainObject(data.checks)) {
    rejectUnknownKeys(data.checks, CHECK_ID_LIST, 'checks', 'checks', fail);
    for (const id of CHECK_ID_LIST) {
      const cfg = (data.checks as Record<string, unknown>)[id];
      if (!isPlainObject(cfg)) continue;
      const kind = CHECK_KEYS[id];
      rejectUnknownKeys(cfg, [kind, ...(CHECK_OPTION_KEYS[id] ?? [])], `checks.${id}`, `checks.${id}`, fail);
      const list = cfg[kind];
      if (Array.isArray(list)) {
        list.forEach((entry, i) => {
          if (isPlainObject(entry)) {
            rejectUnknownKeys(entry, SUPPRESSION_KEYS, `checks.${id}.${kind}.${i}`, 'a suppression', fail);
          }
        });
      }
    }
  }
}

function suppressionProblem(id: keyof ChecksConfig, pattern: string): string | null {
  switch (id) {
    case 'overflow':
    case 'layout':
    case 'content':
    case 'keyboard':
      return isBlanketSelector(pattern) ? `"${pattern}": ${BLANKET_REASON}` : null;
    case 'outside-links':
      return outsideLinksPatternProblem(pattern);
    case 'a11y': {
      const [rule = '', ...rest] = pattern.trim().split(/\s+/);
      return rule === '*' || (rest.length > 0 && isBlanketSelector(rest.join(' ')))
        ? `"${pattern}": ${BLANKET_REASON}`
        : null;
    }
    case 'broken-links':
      return isBlanketGlob(pattern) ? `"${pattern}": ${BLANKET_REASON}` : null;
    case 'perf':
      return perfPatternProblem(pattern);
    case 'security':
      return securityPatternProblem(pattern);
    case 'page-basics':
      return pageBasicsPatternProblem(pattern);
    case 'console':
      return textPatternProblem(pattern);
    case 'duplicate-requests':
    case 'failed-requests':
      try {
        parseRequestPattern(pattern);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
  }
}

export interface SpecDataContext {
  /** The file name in messages. */
  display: string;
  /** Absolute file line of every key, by dotted path relative to the spec data. */
  lines: Record<string, number>;
  /** Keys the top level of the data accepts. */
  acceptedKeys: readonly string[];
  /** What an unknown key is "in": `the spec frontmatter`, or `spec "about"`. */
  where: string;
  /** For one entry of a YAML file: its id and key line. A problem with no line of its own (a missing key) is reported there, naming the spec. */
  entry?: { id: string; line: number };
}

type FailAt = (message: string, path: string) => never;

/** The problem with the first schema issue: a missing key or a bad value, at the line of its key. */
function failOnSchemaIssue(issue: { path: PropertyKey[]; message: string }, data: unknown, ctx: SpecDataContext, failAt: FailAt): never {
  const path = issue.path.map(String).join('.');
  let cursor: unknown = data;
  for (const seg of issue.path) {
    cursor = isPlainObject(cursor) || Array.isArray(cursor) ? (cursor as Record<string, unknown>)[String(seg)] : undefined;
  }
  const missing = cursor === undefined;
  const inEntry = ctx.entry === undefined ? '' : ` in spec "${ctx.entry.id}"`;
  return failAt(missing ? `missing required key "${path}"${inEntry}` : `${path}: ${issue.message}`, path);
}

/** Fails on a suppression the check cannot take; one with no reason is a warning. */
function checkSuppressions(frontmatter: SpecFrontmatter, ctx: SpecDataContext, failAt: FailAt): SpecWarning[] {
  const { display, lines } = ctx;
  const warnings: SpecWarning[] = [];
  const checks = frontmatter.checks;
  for (const id of CHECK_ID_LIST) {
    const cfg = checks[id];
    if (!cfg) continue;
    const kind = CHECK_KEYS[id];
    const list = (cfg as Record<string, Suppression[]>)[kind] ?? [];
    list.forEach((s, i) => {
      const p = `checks.${id}.${kind}.${i}`;
      const problem = suppressionProblem(id, s.pattern);
      if (problem) failAt(problem, p);
      if (s.reason === undefined) {
        const w: SpecWarning = {
          file: display,
          line: lineFor(lines, p),
          message: `suppression "${s.pattern}" in checks.${id}.${kind} has no reason; use { pattern, reason }`,
        };
        warnings.push(w);
      }
    });
  }
  return warnings;
}

/** A dynamic route needs a concrete url to visit; a flow id appears once. */
function checkRouteAndFlows(frontmatter: SpecFrontmatter, failAt: FailAt): void {
  if (isDynamicRoute(frontmatter.route) && frontmatter.url === undefined) {
    failAt(`route "${frontmatter.route}" is dynamic: add a "url" key with a concrete path to visit`, 'route');
  }
  const seen = new Set<string>();
  frontmatter.flows.forEach((flow, i) => {
    if (seen.has(flow.id)) failAt(`duplicate flow id "${flow.id}"`, `flows.${i}.id`);
    seen.add(flow.id);
  });
}

/**
 * Checks the keys and values of one spec (the frontmatter of a `.md` file, or one entry of a YAML file) and returns
 * them with their warnings. Throws a SpecError at the line of the first problem.
 */
export function validateSpecData(
  data: unknown,
  ctx: SpecDataContext,
): { frontmatter: SpecFrontmatter; warnings: SpecWarning[] } {
  const { display, lines } = ctx;
  const failAt: FailAt = (message, path) => {
    throw new SpecError(message, { file: display, line: lineFor(lines, path, ctx.entry?.line), path });
  };
  checkUnknownKeys(data, ctx.acceptedKeys, ctx.where, failAt);

  const result = FrontmatterSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    if (issue) failOnSchemaIssue(issue, data, ctx, failAt);
  }
  const frontmatter: SpecFrontmatter = result.data!;
  const warnings = checkSuppressions(frontmatter, ctx, failAt);
  checkRouteAndFlows(frontmatter, failAt);
  return { frontmatter, warnings };
}

export function parseSpec(
  text: string,
  file: string,
  root: string,
): { spec: Spec; warnings: SpecWarning[] } {
  const absFile = resolve(file);
  const display = toPosix(relative(root, absFile)) || file;
  const { yaml, body } = splitFrontmatter(text, display);
  const lc = new LineCounter();
  const doc = parseDocument(yaml, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });

  const lines: Record<string, number> = {};
  collectLines(doc.contents, '', lc, lines, 1);

  const firstError = doc.errors[0];
  if (firstError) {
    const offset = firstError.pos[0];
    throw new SpecError(`invalid YAML: ${firstError.message.split('\n')[0]}`, {
      file: display,
      line: lc.linePos(offset).line + 1,
    });
  }
  const data: unknown = doc.toJS();
  if (!isPlainObject(data)) {
    throw new SpecError(
      `frontmatter must be a mapping with at least route and purpose; accepted keys: ${FRONTMATTER_KEYS.join(', ')}`,
      { file: display, line: 2 },
    );
  }
  const { frontmatter, warnings } = validateSpecData(data, {
    display,
    lines,
    acceptedKeys: FRONTMATTER_KEYS,
    where: 'the spec frontmatter',
  });

  const stem = basename(absFile).replace(/\.md$/i, '');
  return {
    spec: { id: stem, file: absFile, relFile: toPosix(relative(root, absFile)), frontmatter, body, lines },
    warnings,
  };
}
