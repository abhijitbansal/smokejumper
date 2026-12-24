import { z } from 'zod';
import { jsonPath, REVIEW_LEVELS, routesLine } from './review-schema';

/** What the answer of an analysis (the file `smokejumper analyze --ingest` reads) may hold: closed objects, bounded text (D269). */
export const ANOMALY_KINDS = ['regression', 'n-plus-one', 'waterfall', 'over-fetch', 'purpose-mismatch', 'cache-miss', 'other'] as const;
export const MAX_ANOMALIES = 100;
export const MAX_ANOMALY_CITES = 10;
/** The most characters of the `route` of an anomaly: a longer route of a run cannot be named by an answer. */
export const MAX_ANOMALY_ROUTE_CHARS = 500;

/** A field an anomaly cannot do without: absent, empty or blank, the error says what belongs there. */
const said = (what: string, max: number) => {
  const missing = `missing: ${what}`;
  return z.string({ error: (issue) => (issue.input === undefined ? missing : undefined) }).regex(/\S/, missing).max(max);
};

/**
 * An anomaly as the answer file writes it: closed, so a misspelt key is an error the writer can fix. What happens
 * (`evidence`), why (`cause`) and what to do (`suggestion`) are three answers, and each is asked for. `cites` is what it
 * stands on: a flag id of the pack (`F3`) or a file the pack names, relative to the run directory.
 */
export const anomalySchema = z
  .object({
    route: z.string().min(1).max(MAX_ANOMALY_ROUTE_CHARS),
    viewport: z.number().int().min(1).optional(),
    kind: z.enum(ANOMALY_KINDS),
    severity: z.enum(REVIEW_LEVELS),
    confidence: z.enum(REVIEW_LEVELS),
    title: z.string().min(1).max(120),
    evidence: said('say what happens (the requests and the numbers)', 1000),
    cause: said('say why it happens', 500),
    suggestion: said('say what to do about it', 500),
    cites: z.array(z.string().min(1).max(500)).min(1).max(MAX_ANOMALY_CITES),
  })
  .strict();

/**
 * An anomaly as `report.json` stores it: lenient like `storedReviewFindingSchema` (an unknown key is dropped, no length
 * limit), so a hand-edited report or one from a newer writer still parses. The enums stay: they are the type of
 * `Report['analysis']`.
 */
export const storedAnomalySchema = z.object({
  route: z.string(),
  viewport: z.number().optional(),
  kind: z.enum(ANOMALY_KINDS),
  severity: z.enum(REVIEW_LEVELS),
  confidence: z.enum(REVIEW_LEVELS),
  title: z.string(),
  evidence: z.string(),
  suggestion: z.string(),
  cites: z.array(z.string()),
});

export const analysisAnswerSchema = z
  .object({
    reviewer: z.object({ model: z.string().max(200).optional(), harness: z.string().max(100).optional() }).strict(),
    anomalies: z.array(anomalySchema).max(MAX_ANOMALIES),
  })
  .strict();

/** The answer of a pack that was written before an anomaly named its cause (0.5.0 and before): the same, but for that. */
const uncausedAnswerSchema = analysisAnswerSchema.extend({ anomalies: z.array(anomalySchema.partial({ cause: true })).max(MAX_ANOMALIES) });

export type Anomaly = z.infer<typeof anomalySchema>;
/** An anomaly as `validateAnalysisAnswer` returns it: without a cause only when the context says the pack asked for none. */
export type ReadAnomaly = Omit<Anomaly, 'cause'> & { cause?: string | undefined };
export type StoredAnomaly = z.infer<typeof storedAnomalySchema>;
export type AnalysisAnswer = z.infer<typeof analysisAnswerSchema>;

/**
 * What the run holds that an answer may point at: the routes of its page passes, the widths they were made at, and what
 * an anomaly may cite (the flag ids of the pack and the file paths it names, relative to the run directory).
 */
export interface AnalysisAnswerContext {
  routes: string[];
  widths: number[];
  citable: string[];
  /** the pack of the run was written before answers named a cause: an anomaly without one is taken */
  causeOptional?: boolean;
}

export type AnalysisAnswerResult = { ok: true; answer: Omit<AnalysisAnswer, 'anomalies'> & { anomalies: ReadAnomaly[] } } | { ok: false; errors: string[] };

const FLAG_ID = /^F\d+$/;

/** Where a line sorts: the route hint, the cite hint, then every other line by anomaly (top-level problems first). */
interface Found {
  rank: 0 | 1 | 2;
  index: number;
  text: string;
}

/** The index of the anomaly a path belongs to, or -1 for a problem outside `anomalies[]`. */
const anomalyIndex = (path: ReadonlyArray<PropertyKey>): number => (path[0] === 'anomalies' && typeof path[1] === 'number' ? path[1] : -1);

const citesHint = (citable: string[]): string => {
  const flags = citable.filter((c) => FLAG_ID.test(c)).length;
  return flags === 0
    ? 'cites: this pack has no flag ids; use a file path it names, relative to the run directory'
    : `cites: use a flag id of pack.md (F1 to F${flags}) or a file path it names, relative to the run directory`;
};

/**
 * Checks the answer an agent wrote against `analysisAnswerSchema`, then against the run: each anomaly's `route` is a
 * route of the run, its `viewport`, when given, a width of the run, and each cite a flag id or a file of the pack, by
 * exact string equality with `ctx.citable` (so no path in an answer is ever resolved). Every problem is listed, one
 * line each, with the JSON path (`anomalies[2].kind: ...`), so the writer can fix them all in one pass.
 *
 * Order of the lines: the routes of the run once (when a route is wrong), the one cites hint (when a cite is wrong),
 * then the other lines in anomaly order (problems of the answer itself first; within an anomaly its shape problems,
 * then route, viewport and cites) (D269).
 */
export function validateAnalysisAnswer(raw: unknown, ctx: AnalysisAnswerContext): AnalysisAnswerResult {
  const found: Found[] = [];
  const parsed = (ctx.causeOptional === true ? uncausedAnswerSchema : analysisAnswerSchema).safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const index = anomalyIndex(issue.path);
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) found.push({ rank: 2, index, text: `${jsonPath([...issue.path, key])}: unknown key` });
      } else {
        found.push({ rank: 2, index, text: `${jsonPath(issue.path)}: ${issue.message}` });
      }
    }
  }
  const anomalies = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as { anomalies?: unknown }).anomalies : undefined;
  if (Array.isArray(anomalies)) {
    let badRoute = false;
    let badCite = false;
    anomalies.forEach((item: unknown, index) => {
      const a = (typeof item === 'object' && item !== null ? item : {}) as { route?: unknown; viewport?: unknown; cites?: unknown };
      if (typeof a.route === 'string' && a.route !== '' && !ctx.routes.includes(a.route)) {
        badRoute = true;
        found.push({ rank: 2, index, text: `anomalies[${index}].route: ${JSON.stringify(a.route)} is not a route of this run` });
      }
      if (typeof a.viewport === 'number' && Number.isInteger(a.viewport) && a.viewport >= 1 && !ctx.widths.includes(a.viewport)) {
        found.push({ rank: 2, index, text: `anomalies[${index}].viewport: ${a.viewport} is not a width of this run (widths: ${ctx.widths.join(', ')})` });
      }
      if (Array.isArray(a.cites)) {
        a.cites.forEach((cite: unknown, j) => {
          // an empty or non-string cite already has its shape error: no second error for the same field
          if (typeof cite !== 'string' || cite === '' || ctx.citable.includes(cite)) return;
          badCite = true;
          found.push({ rank: 2, index, text: `anomalies[${index}].cites[${j}]: ${JSON.stringify(cite)} is not a flag id or a file of this pack` });
        });
      }
    });
    // the hints once, first, so a long list is not repeated per error
    if (badRoute) found.push({ rank: 0, index: -1, text: routesLine(ctx.routes) });
    if (badCite) found.push({ rank: 1, index: -1, text: citesHint(ctx.citable) });
  }
  if (found.length > 0 || !parsed.success) {
    const sorted = found.map((e, i) => ({ ...e, i })).sort((a, b) => a.rank - b.rank || a.index - b.index || a.i - b.i);
    return { ok: false, errors: sorted.map((e) => e.text) };
  }
  return { ok: true, answer: parsed.data };
}

/** The JSON Schema of `analysisAnswerSchema`, written to `anomalies.schema.json` for the agent that writes the answer. */
export function analysisAnswerJsonSchema(): object {
  return z.toJSONSchema(analysisAnswerSchema, { io: 'input' });
}
