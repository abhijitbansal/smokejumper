/**
 * What a page wrote, made safe to read: a direction control can reorder the line it stands on and a run of characters drawn as
 * nothing can hide in it, so both are shown as codes, `\u{202E}`. It works on the text of the report before any tab reads it,
 * so a cut counts what is shown. Routes, addresses, ids and file paths stay as stored: the page links and filters by them.
 */
import { showHiddenCharacters, type Report } from '@smokejumper/core';

/** The marks, the embeddings and overrides, the isolates. One alone is enough to reorder a line, so every one is coded. */
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export const visible = (text: string): string =>
  showHiddenCharacters(text).replace(DIRECTION, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);

/** The keys whose values name a thing the page links, filters or copies by. */
const AS_STORED = ['id', 'fingerprint', 'groupKey', 'oldGroupKey', 'route', 'url', 'urls', 'helpUrl', 'request', 'specId', 'flowId', 'file', 'screenshot', 'trace', 'requestLog', 'specFile', 'path', 'coverage'];

/** `value` with every string under it made visible, but for the values of the keys in `keep`. */
function walk(value: unknown, keep: ReadonlySet<string>): unknown {
  if (typeof value === 'string') return visible(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, keep));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, under]) => [key, keep.has(key) ? under : walk(under, keep)]));
}

// the evidence of a finding, a flow or a judgment of the run is file paths; that of a model (review, analysis) is a sentence
const FILES: ReadonlySet<string> = new Set([...AS_STORED, 'evidence']);
const SENTENCES: ReadonlySet<string> = new Set(AS_STORED);

const shownAs = <T>(value: T, keep: ReadonlySet<string>): T => walk(value, keep) as T;

export function shownReport(report: Report): Report {
  return {
    ...report,
    findings: shownAs(report.findings, FILES),
    flows: shownAs(report.flows, FILES),
    judgments: shownAs(report.judgments, FILES),
    warnings: shownAs(report.warnings, FILES),
    ...(report.review === undefined ? {} : { review: shownAs(report.review, SENTENCES) }),
    ...(report.analysis === undefined ? {} : { analysis: shownAs(report.analysis, SENTENCES) }),
  };
}
