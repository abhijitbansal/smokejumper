import { APP_VERSION_PATTERN } from '@smokejumper/spec';
import { redactText } from './redact';

/** Where a run's app version came from (D347); `ai` is written by `review --ingest` and is advisory. */
export const APP_VERSION_SOURCES = ['env', 'config', 'package.json', 'meta', 'next-data', 'header', 'ai'] as const;
export type AppVersionSource = (typeof APP_VERSION_SOURCES)[number];

/** The version of the app under test and where it came from: `Report['run']['app']`. */
export interface RunApp {
  version: string;
  source: AppVersionSource;
}

/** A version has at most 64 characters; text longer than this, with its invisible characters, is not read at all. */
const MAX_RAW_CHARS = 1024;
/**
 * C0 controls, DEL, C1 controls, zero-width characters, and the bidi marks, embeddings, overrides and isolates: nothing a
 * reader can see, and some of them rewrite what the text around them looks like.
 */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** Why a text is not a version: it does not match `APP_VERSION_PATTERN`, or it matches and has the shape of a secret. */
export type AppVersionProblem = 'not-a-version' | 'secret-shape';

/** `cleanAppVersion` with the reason it gave nothing. Never throws. */
export function checkAppVersion(raw: unknown): { version: string } | { problem: AppVersionProblem } {
  try {
    if (typeof raw !== 'string' || raw.length > MAX_RAW_CHARS) return { problem: 'not-a-version' };
    const version = raw.replace(INVISIBLE, '').trim();
    if (!APP_VERSION_PATTERN.test(version)) return { problem: 'not-a-version' };
    return redactText(version) === version ? { version } : { problem: 'secret-shape' };
  } catch {
    return { problem: 'not-a-version' };
  }
}

/**
 * Untrusted text to a version, or null: C0, C1, DEL, zero-width and bidi controls removed, trimmed, then
 * `APP_VERSION_PATTERN`, then dropped when `redactText` would change it (a secret-shaped value would be masked in the stored
 * report, and the schema would then refuse that report). Never throws.
 */
export function cleanAppVersion(raw: unknown): string | null {
  const checked = checkAppVersion(raw);
  return 'version' in checked ? checked.version : null;
}

const SOURCE_LABELS: Record<AppVersionSource, string> = {
  env: 'SMOKEJUMPER_APP_VERSION',
  config: 'the config',
  'package.json': 'package.json',
  meta: 'a meta tag of the page',
  'next-data': 'the Next.js build id of the page',
  header: 'the x-app-version header',
  ai: 'read from the page by the AI review, not verified',
};

/** The words a report puts after the version. */
export function appSourceLabel(source: AppVersionSource): string {
  return SOURCE_LABELS[source];
}
