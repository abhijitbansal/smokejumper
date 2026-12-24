/**
 * What one page load shows by itself, with no other page and no earlier run to compare with: redirects, data asked for
 * twice, an answer body that is late, hashed files without a cache header, images that fail, and a server or a network
 * that is slow to answer. A log holds no send time, so two calls of a fast poll within one load count as asked twice.
 */
import type { RequestLogEntry } from '@smokejumper/core';
import { isOtherSite } from './endpoint-join';
import { median } from './outliers';
import { ANALYZE, type PagePattern } from './types';

/** A call of the page: its log entry and its address as `callPath` writes it. */
export interface LoadedCall {
  entry: RequestLogEntry;
  path: string;
}

const LIMITS = ANALYZE.patterns;
const FILE_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'image', 'font']);
/** A failure that says the page or this machine stopped the request, not that the image could not be had. */
const NOT_A_FAILURE: ReadonlySet<string> = new Set(['net::ERR_ABORTED', 'net::ERR_BLOCKED_BY_CLIENT']);
// the failure of a request log is text of the run folder: only an error code of the browser is repeated in a message
const BROWSER_ERROR = /^net::ERR_[A-Z0-9_]{1,80}$/;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const succeeded = ({ entry }: LoadedCall): boolean => entry.failure === undefined && entry.status !== undefined && entry.status >= 200 && entry.status < 300;
const isData = ({ entry }: LoadedCall): boolean => entry.resourceType === 'fetch' || entry.resourceType === 'xhr';
const endpointOf = ({ entry, path }: LoadedCall): string => `${entry.method} ${path.split('?')[0] ?? path}`;
/** A redacted or cut address is not the whole address: two of them that read the same may differ. */
const isWhole = (url: string): boolean => !url.includes('REDACTED') && !url.endsWith('…');

/** The redirects the page's own request went through: the document entries at the start of the log with a 3xx status. */
function leadingHops(calls: readonly LoadedCall[]): number {
  let hops = 0;
  while (true) {
    const entry = calls[hops]?.entry;
    if (entry?.resourceType !== 'document' || entry.status === undefined || entry.status < 300 || entry.status >= 400) return hops;
    hops++;
  }
}

function redirect(calls: readonly LoadedCall[]): PagePattern[] {
  const hops = leadingHops(calls);
  const self = calls.slice(0, hops).some(({ entry }, index) => calls[index + 1]?.entry.url === entry.url && isWhole(entry.url));
  // one redirect to another address (to https, to a slash) is what sites do
  return hops >= 2 || self ? [{ kind: 'redirect', hops, self }] : [];
}

function slowServer(calls: readonly LoadedCall[], lcpMs: number | null): PagePattern[] {
  const document = calls[leadingHops(calls)]?.entry;
  const timing = document?.resourceType === 'document' ? document.timing : undefined;
  const wait = Math.round((timing?.dnsMs ?? 0) + (timing?.connectMs ?? 0) + (timing?.ttfbMs ?? 0));
  const isMostOfTheLoad = wait > LIMITS.serverWaitMs && lcpMs !== null && wait >= lcpMs / 2;
  if (wait > LIMITS.serverWaitPoorMs || isMostOfTheLoad) return [{ kind: 'slow-server', ms: wait, lcpMs }];
  const firstBytes = calls.flatMap(({ entry }) => (entry.timing?.ttfbMs === undefined || entry.timing.ttfbMs === null ? [] : [entry.timing.ttfbMs]));
  if (firstBytes.length < LIMITS.serverSampleRequests) return [];
  const usual = Math.round(median(firstBytes));
  return usual > LIMITS.serverWaitPoorMs ? [{ kind: 'slow-server', ms: usual, lcpMs, requests: firstBytes.length }] : [];
}

function repeatedData(own: readonly LoadedCall[]): PagePattern[] {
  const times = new Map<string, { call: LoadedCall; times: number }>();
  for (const call of own) {
    const { entry } = call;
    if (!isData(call) || entry.method !== 'GET' || !succeeded(call) || entry.fromCache === true || !isWhole(entry.url)) continue;
    const seen = times.get(entry.url) ?? { call, times: 0 };
    seen.times++;
    times.set(entry.url, seen);
  }
  const repeated = [...times.values()].filter((group) => group.times > 1).sort((a, b) => b.times - a.times || compareText(a.call.path, b.call.path));
  const [most] = repeated;
  return most === undefined ? [] : [{ kind: 'repeated-data', endpoint: endpointOf(most.call), times: most.times, others: repeated.length - 1 }];
}

function slowBody(own: readonly LoadedCall[]): PagePattern[] {
  const late = own
    .filter((call) => {
      const { entry } = call;
      if (!isData(call) || !succeeded(call) || entry.fromCache === true) return false;
      // a large body takes time to move, and a stream is meant to stay open
      if (entry.bodyBytes === undefined || entry.bodyBytes > LIMITS.slowBodyMaxBytes || entry.contentType?.startsWith('text/event-stream') === true) return false;
      return (entry.timing?.downloadMs ?? 0) > LIMITS.slowBodyMs;
    })
    .sort((a, b) => (b.entry.timing?.downloadMs as number) - (a.entry.timing?.downloadMs as number) || compareText(a.path, b.path));
  const [slowest] = late;
  if (slowest === undefined) return [];
  const { timing, bodyBytes } = slowest.entry;
  return [{ kind: 'slow-body', endpoint: endpointOf(slowest), ms: Math.round(timing?.downloadMs as number), bytes: bodyBytes as number, others: late.length - 1 }];
}

/**
 * Whether a part of a file name is what a build writes for the file's content. Eight letters alone are a hash only where
 * one stands, at the end and after a name (`index-DiwrgTda`): `HomePage` is a name.
 */
function isHash(part: string, mayBeLetters: boolean): boolean {
  if (part.length < 8 || !/^[A-Za-z0-9]+$/.test(part)) return false;
  if (/^[0-9a-f]+$/i.test(part)) return /\d/.test(part);
  if (!/[a-z]/.test(part) || !/[A-Z]/.test(part)) return false;
  return /\d/.test(part) || (mayBeLetters && part.length === 8 && (part.match(/[A-Z]/g)?.length ?? 0) >= 2);
}

const hasHashedName = (path: string): boolean => {
  const name = (path.split('?')[0] ?? '').split('/').pop() ?? '';
  const parts = name.slice(0, name.lastIndexOf('.')).split(/[-._~]/);
  return parts.some((part, index) => isHash(part, index > 0 && index === parts.length - 1));
};

function uncachedFiles(own: readonly LoadedCall[]): PagePattern[] {
  const found = own.filter(
    (call) =>
      call.entry.method === 'GET' && FILE_TYPES.has(call.entry.resourceType) && succeeded(call) && call.entry.fromCache !== true && (call.entry.cacheControl ?? '').trim() === '' && hasHashedName(call.path),
  );
  const paths = [...new Set(found.map((call) => call.path))].sort(compareText);
  return paths.length < LIMITS.hashedFiles ? [] : [{ kind: 'uncached-files', files: paths.length, example: paths[0] as string }];
}

/** Why an image could not be had; `null` for one that was, or that nobody waited for. */
function imageProblem({ status, failure }: RequestLogEntry): string | null {
  if (status !== undefined && status >= 400) return String(status);
  if (failure === undefined || NOT_A_FAILURE.has(failure)) return null;
  return BROWSER_ERROR.test(failure) ? failure : 'an error';
}

function failedImages(calls: readonly LoadedCall[]): PagePattern[] {
  const failed = calls.flatMap((call) => {
    const problem = call.entry.resourceType === 'image' ? imageProblem(call.entry) : null;
    return problem === null ? [] : [{ path: call.path, problem }];
  });
  if (failed.length === 0) return [];
  const reasons = new Map<string, number>();
  for (const { problem } of failed) reasons.set(problem, (reasons.get(problem) ?? 0) + 1);
  return [
    {
      kind: 'failed-images',
      count: failed.length,
      reasons: [...reasons].sort(([a, n], [b, m]) => m - n || compareText(a, b)),
      example: failed.map((image) => image.path).sort(compareText)[0] as string,
    },
  ];
}

/** `calls` in the order of the log, the page's own document first. */
export function pagePatterns(calls: readonly LoadedCall[], pageUrl: string, lcpMs: number | null): PagePattern[] {
  const own = calls.filter(({ entry, path }) => !isOtherSite(`${entry.method} ${path}`, pageUrl));
  return [...slowServer(calls, lcpMs), ...redirect(calls), ...repeatedData(own), ...slowBody(own), ...uncachedFiles(own), ...failedImages(calls)];
}
