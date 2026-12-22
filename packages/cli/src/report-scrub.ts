/**
 * The secret values a run knows, taken out of every text of its report (D424, D416 8). The request logs and page texts have
 * them replaced as they are saved; a finding, a flow, a judgment or a warning of the same words would still show the value.
 * `buildReport` runs this once the fingerprints and group keys are made, so those do not change, and before it cuts a text.
 *
 * What is kept follows from the report schema, not from a list here (D427): every value it takes from a closed set (`enum`,
 * `literal`), and every string it marks as a name (`reportName`: ids, routes and paths of the app, digests, check and rule
 * names, files of the run folder). A string held to a pattern (a commit, a file status) is kept when the masked text would no
 * longer fit it. Everything else is free text, a part the schema says nothing of included.
 */
import { reportDetails, reportName, ReportSchema, type Report } from '@smokejumper/core';
import { z } from 'zod';

type Scrub = (text: string) => string;

/** The two names inside `details`, which the schema otherwise leaves to each check. */
const DETAIL_NAMES: ReadonlySet<string> = new Set(['ruleId', 'flowId']);

/** The schema of the value under `key` of an object held to `schema`; undefined where the schema says nothing. */
function childOf(schema: z.ZodType | undefined, key: string): z.ZodType | undefined {
  if (schema === reportDetails) return DETAIL_NAMES.has(key) ? reportName : undefined;
  if (schema instanceof z.ZodObject) return (schema.shape as Record<string, z.ZodType>)[key];
  return schema instanceof z.ZodRecord ? (schema.valueType as z.ZodType) : undefined;
}

/** A free text, masked; a text that a pattern holds to a form stays when the mask would break that form. */
function maskedText(schema: z.ZodType | undefined, value: string, scrub: Scrub): string {
  const masked = scrub(value);
  if (masked === value || !(schema instanceof z.ZodString)) return masked;
  return schema.safeParse(value).success && !schema.safeParse(masked).success ? value : masked;
}

/** `value` with every free string in it scrubbed, read by its place in `schema`; the keys of an object are the tool's own words and stay. */
function deep(schema: z.ZodType | undefined, value: unknown, scrub: Scrub): unknown {
  if (schema === reportName) return value;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return deep(schema.unwrap() as z.ZodType, value, scrub);
  if (schema instanceof z.ZodEnum || schema instanceof z.ZodLiteral) return value;
  if (typeof value === 'string') return maskedText(schema, value, scrub);
  if (Array.isArray(value)) {
    const item = schema instanceof z.ZodArray ? (schema.element as z.ZodType) : undefined;
    return value.map((entry) => deep(item, entry, scrub));
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, deep(childOf(schema, key), entry, scrub)]));
}

export const scrubFound = (report: Report, scrub: Scrub): Report => deep(ReportSchema, report, scrub) as Report;
