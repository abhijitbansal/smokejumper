/**
 * The items of `analysisStats` in `report.json`: each flagged number as a sentence a person can read (F6). A sentence names no
 * screen size, so the report can say the same thing of several sizes once. A size or a request count far below the usual one
 * has a kind of its own (`-low`), so the report never calls a lighter page heavier (G2). `stats.json`, the AI pack and
 * `analyze --print` keep the words of `flags.ts`.
 */
import { capText, type AnalysisItem } from '@smokejumper/core';
import { buildFlags, counted, otherSitesWords, percent, reasonWords, WATCHED_STATUS, type FlagWords } from '../analyze/flags';
import type { AnalysisStats, Flag, Outlier, PageDelta, PagePattern } from '../analyze/types';

const ENDPOINT_MAX = 300;
const MESSAGE_MAX = 500;

const STATUS_CLASS: Record<(typeof WATCHED_STATUS)[number], string> = {
  '4xx': 'Requests the server refused (400 to 499)',
  '5xx': 'Server errors (500 to 599)',
  failed: 'Requests the browser could not finish',
};

const KB = 1024;
const WHOLE_FROM_KB = 10;

/** `1.0 KB`, `175 KB`, `3.7 MB`: no more exact than a reader needs, so that sizes that differ by a few bytes read the same. */
function size(bytes: number): string {
  if (bytes >= KB * KB) return `${(bytes / KB / KB).toFixed(1)} MB`;
  return bytes >= WHOLE_FROM_KB * KB ? `${Math.round(bytes / KB)} KB` : `${(bytes / KB).toFixed(1)} KB`;
}

function outlierSentence({ metric, value, median, samples, endpoint = '' }: Outlier): string {
  switch (metric) {
    case 'transfer':
      return `It transfers ${size(value)}. A typical page of this run transfers ${size(median)}.`;
    case 'requests':
      return `It makes ${value} requests. A typical page of this run makes ${median}.`;
    case 'lcp':
      return `Its main content shows after ${value} ms. On a typical page of this run it shows after ${median} ms.`;
    case 'latency':
      return `${endpoint} took ${value} ms here. On the ${samples} page visits that made this request it usually takes ${median} ms.`;
  }
}

function statusSentence({ statusMix: { current, previous } }: PageDelta): string {
  return WATCHED_STATUS.filter((klass) => current[klass] !== previous[klass])
    .map((klass) => `${STATUS_CLASS[klass]}: ${previous[klass]} in the earlier run, ${current[klass]} now.`)
    .join(' ');
}

function patternSentence(pattern: PagePattern): string {
  switch (pattern.kind) {
    case 'redirect':
      return pattern.self && pattern.hops === 1
        ? 'The page redirects to its own address before it loads, so every visit waits for one more round trip.'
        : `The page goes through ${pattern.hops} redirects before it loads, so every visit waits for each of them.`;
    case 'repeated-data': {
      const others = pattern.others > 0 ? ` ${counted(pattern.others, 'other address is', 'other addresses are')} asked more than once too.` : '';
      return `One page load asks ${pattern.endpoint} ${pattern.times} times, so a visitor downloads the same data again.${others}`;
    }
    case 'slow-body':
      return `The body of ${pattern.endpoint} arrived ${pattern.ms} ms after the server started to answer, so what it fills shows that much later.`;
    case 'uncached-files':
      return `${pattern.files} files that get a new name when they change are sent with no Cache-Control header, such as ${pattern.example}, so a returning visitor may ask for each of them again.`;
    case 'failed-images':
      return `${counted(pattern.count, 'image request', 'image requests')} of the page failed (${reasonWords(pattern.reasons)}), such as ${pattern.example}. A visitor may see a gap where a picture should be.`;
    case 'slow-server':
      return pattern.requests === undefined
        ? `The server took ${pattern.ms} ms to send the first byte of the page. The wait is the network or the server, and a visitor looks at a blank screen for it.`
        : `Half of the ${pattern.requests} requests of the page waited ${pattern.ms} ms or longer for an answer. The wait is the network or the server.`;
  }
}

const PLAIN_WORDS: FlagWords = {
  outlier: outlierSentence,
  transferGrew: (change) => `It transferred ${size(change.previous)} in the earlier run and transfers ${size(change.current)} now${percent(change)}.`,
  lcpGrew: (change) => `Its main content showed after ${change.previous} ms in the earlier run and shows after ${change.current} ms now${percent(change)}.`,
  endpointNew: (endpoint) => `${endpoint} is requested now. The earlier run did not request it.`,
  endpointGone: (endpoint) => `${endpoint} is not requested now. The earlier run requested it.`,
  statusMix: statusSentence,
  otherSitesNew: (change) => `Other sites are asked for something the earlier run did not ask them for: ${otherSitesWords(change)}.`,
  otherSitesGone: (change) => `Other sites are no longer asked for something the earlier run asked them for: ${otherSitesWords(change)}.`,
  pattern: patternSentence,
};

/** The addresses of the routes that have more than one, by page key: a sentence of such a route says which address it means. */
function addressesToName(pages: AnalysisStats['pages']): ReadonlyMap<string, string> {
  const paths = new Map<string, Set<string>>();
  for (const page of pages) paths.set(page.route, (paths.get(page.route) ?? new Set()).add(page.path));
  return new Map(pages.filter((page) => (paths.get(page.route)?.size ?? 0) > 1).map((page) => [page.key, page.path]));
}

const isLow = (flag: Flag, outliers: readonly Outlier[]): boolean =>
  outliers.some((o) => o.direction === 'low' && flag.kind === `outlier-${o.metric}` && flag.page === o.page && flag.endpoint === o.endpoint);

/** The first `max` flags of `stats` as the report holds them. */
export function reportItems(stats: AnalysisStats, max: number): AnalysisItem[] {
  const outliers = stats.outliers;
  const plain = new Map(buildFlags(outliers, stats.compare?.pages ?? [], PLAIN_WORDS, stats.pages).map((flag) => [flag.id, flag.message]));
  const addresses = addressesToName(stats.pages);
  return stats.flags.slice(0, max).map((flag) => {
    const { id, route, viewport, endpoint, page } = flag;
    const address = addresses.get(page);
    const sentence = plain.get(id) ?? flag.message;
    return {
      id,
      kind: isLow(flag, outliers) ? `${flag.kind}-low` : flag.kind,
      route,
      viewport,
      ...(endpoint === undefined ? {} : { endpoint: capText(endpoint, ENDPOINT_MAX) }),
      message: capText(address === undefined ? sentence : `${address}: ${sentence}`, MESSAGE_MAX),
    };
  });
}
