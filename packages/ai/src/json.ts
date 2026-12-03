/**
 * JSON from model replies (D35). Replies come wrapped in ```json fences or prose, so `extractJson`
 * looks for top-level balanced {...} or [...] regions, keeps the ones that parse, and accepts
 * exactly one. A ```json (or bare ```) fence is searched first; prose outside it is used only when
 * the fences hold no JSON. `summarizeIssues` turns a zod error into the line sent back on retry.
 */
export type JsonExtraction = { ok: true; value: unknown } | { ok: false; error: string };

const MAX_CHARS = 200_000;
const MAX_ISSUES = 5;
const MAX_STARTS = 2_000;
// ``` + optional info string + optional newline + body, up to the next ```
const FENCE = /```[ \t]*([A-Za-z0-9_+-]*)[ \t]*\r?\n?([\s\S]*?)```/g;

export function extractJson(text: string): JsonExtraction {
  if (text.length > MAX_CHARS) {
    return { ok: false, error: `reply too long to scan for JSON (${text.length} chars, limit ${MAX_CHARS})` };
  }
  const fenced: string[] = [];
  for (const m of text.matchAll(FENCE)) {
    const info = (m[1] ?? '').toLowerCase();
    if (info === '' || info.startsWith('json')) fenced.push(m[2] ?? '');
  }
  if (fenced.length > 0) {
    const inFences = scan(fenced.join('\n'));
    if (inFences.values.length > 0) return decide(inFences);
  }
  return decide(scan(text));
}

interface Scan {
  values: unknown[];
  firstError?: string;
}

function decide(found: Scan): JsonExtraction {
  if (found.values.length === 1) return { ok: true, value: found.values[0] };
  if (found.values.length > 1) {
    return { ok: false, error: `found ${found.values.length} JSON values; expected exactly one object or array` };
  }
  if (found.firstError !== undefined) return { ok: false, error: `invalid JSON: ${found.firstError}` };
  return { ok: false, error: 'no JSON object or array found in the reply' };
}

function scan(text: string): Scan {
  const result: Scan = { values: [] };
  let starts = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') {
      i += 1;
      continue;
    }
    if (++starts > MAX_STARTS) break;
    const end = closingIndex(text, i);
    if (end < 0) {
      i += 1;
      continue;
    }
    try {
      result.values.push(JSON.parse(text.slice(i, end + 1)));
    } catch (err) {
      result.firstError ??= err instanceof Error ? err.message : String(err);
    }
    i = end + 1; // a balanced region is one candidate, parsed or not: never dig inside it
  }
  return result;
}

/** Index of the bracket that closes the one at `start`, honouring JSON strings; -1 when unbalanced. */
function closingIndex(text: string, start: number): number {
  const expected: string[] = [];
  let inString = false;
  for (let k = start; k < text.length; k++) {
    const c = text[k];
    if (inString) {
      if (c === '\\') k += 1;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') expected.push('}');
    else if (c === '[') expected.push(']');
    else if (c === '}' || c === ']') {
      if (expected.pop() !== c) return -1;
      if (expected.length === 0) return k;
    }
  }
  return -1;
}

/**
 * A zod error as one line, for the retry message and for cache errors:
 * "actions.0.target: message; flows: message; and 3 more".
 */
export function summarizeIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string {
  const parts = issues.slice(0, MAX_ISSUES).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
  if (issues.length > MAX_ISSUES) parts.push(`and ${issues.length - MAX_ISSUES} more`);
  return parts.join('; ');
}
