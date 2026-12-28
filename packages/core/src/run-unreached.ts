import { redactText } from './redact';
import { PoolFailure } from './run-pool';
import { stoppedByRefusals } from './refusal';
import { authFor } from './run-probes';
import type { RunSession } from './run-session';
import { rateLimited } from './turned-away';
import type { RunOutcome } from './types';

/** What a pass gives, as far as this file reads it. */
interface PassOutcome {
  warnings: string[];
  findings: ReadonlyArray<{ checkId: string; target: string; message: string }>;
}

/** The links a pass read, and whether it carried credentials. */
export interface PassLinks {
  links: string[];
  guarded: boolean;
}

/** A pass whose page was not reached: what it said, how to run it again, and how to record the one that counts. */
export interface Unreached {
  url: string;
  /** what the browser said */
  error: string;
  /** when it was lost */
  at: number;
  /** runs the pass again; whether its page loaded this time, and how to record it */
  again(): Promise<{ loaded: boolean; record(note?: string): PassLinks }>;
  /** records the pass as it was */
  record(): PassLinks;
}

/** After this many addresses that stay lost the site is taken to be down, and no other is asked for again. */
const MAX_LOST = 3;

/** How long what was lost rests before it is asked for again: a connection that broke is seldom back at once. */
const LOST_WAIT_MS = 30_000;

/** An answer that never came, or a connection that broke: not a certificate, a download or a loop of redirects. */
const LOST = /net::ERR_(?:CONNECTION_|TIMED_OUT|NETWORK_|INTERNET_DISCONNECTED|NAME_|DNS_|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|SOCKET_|HTTP2_P|QUIC_|PROXY_CONNECTION_|TUNNEL_CONNECTION_)|\bTimeout \d+ms exceeded|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE)\b|socket hang up/;

/** The error of a page that was not reached, or null. */
export function lostPage(result: PassOutcome): string | null {
  const message = result.findings.find((f) => f.checkId === 'page' && f.target === 'unreachable')?.message;
  return message !== undefined && LOST.test(message) ? message.replace(/^Page did not load: /, '') : null;
}

/** Whether the pass has a page to speak of: no error of the browser, and no refusal of the site. */
export const hasLoaded = (result: PassOutcome & { page: { status: number | null } }): boolean =>
  result.page.status !== null && !(result.page.status >= 400) && !result.findings.some((f) => f.checkId === 'page' && f.target === 'unreachable');

/** The result of a second try, with the one line that says it was needed. */
export function withNote<R extends PassOutcome>(result: R, note: string | undefined): R {
  return note === undefined ? result : { ...result, warnings: [note, ...result.warnings] };
}

/** Rests until `at` is `LOST_WAIT_MS` ago, never past the deadline. */
async function rest(s: RunSession, at: number): Promise<void> {
  const left = Math.min(at + (s.plan.lostWaitMs ?? LOST_WAIT_MS), s.plan.deadline) - Date.now();
  if (left > 0) await new Promise((done) => setTimeout(done, left));
}

/** Whether the run may ask again at all: it has time, and the site neither refuses it nor asked it for fewer requests. */
const mayAsk = (s: RunSession): boolean => s.stayedLost.size < MAX_LOST && Date.now() < s.plan.deadline && !stoppedByRefusals(s.refusals) && !rateLimited(s);

/** Whether the app answers: a page loaded, or the start page of a crawl answered its probe, without which there is no crawl. */
const isUp = (s: RunSession): boolean => s.plan.mode === 'crawl' || s.pages.some((p) => p.status !== null);

/**
 * Asks once more for each page that was not reached, now that the other pages are done (D633): a connection of this
 * computer that broke for a minute is no fault of the site. Not when the app is down, nor once three addresses of the run
 * stayed lost, the time is up, or `again` is false (the run broke off): then what the first try said counts. The links the
 * passes read.
 */
export async function settleUnreached(s: RunSession, again: boolean): Promise<PassLinks[]> {
  const waiting = s.unreached.splice(0);
  const read: PassLinks[] = [];
  if (waiting.length === 0) return read;
  if (again && isUp(s) && mayAsk(s)) {
    s.deps.log.info(`asking again for ${waiting.length === 1 ? '1 page that was' : `${waiting.length} pages that were`} not reached`);
    await rest(s, Math.max(...waiting.map((pass) => pass.at)));
  }
  for (const pass of waiting) {
    if (!(again && isUp(s) && mayAsk(s)) || s.stayedLost.has(pass.url)) {
      read.push(pass.record());
      continue;
    }
    let second: Awaited<ReturnType<Unreached['again']>>;
    try {
      second = await pass.again();
    } catch (e) {
      // the browser is gone: every page still says what its first try said, and the run ends as one that broke off
      for (const left of waiting.slice(waiting.indexOf(pass))) left.record();
      throw e instanceof PoolFailure ? e : new PoolFailure(e);
    }
    if (!second.loaded) s.stayedLost.add(pass.url);
    read.push(second.record(second.loaded ? `did not load at first, and loaded when it was asked for again: ${redactText(pass.error)}` : undefined));
  }
  return read;
}

/** The address of a link that gave no answer because its connection broke, or undefined. */
function lostLink(finding: RunOutcome['findings'][number]): string | undefined {
  const { url, status, error } = finding.details ?? {};
  return finding.checkId === 'broken-links' && status === null && typeof url === 'string' && typeof error === 'string' && LOST.test(error) ? url : undefined;
}

/**
 * Asks once more for each link that gave no answer, at the end of the run: one that answers now is no broken link. A crawl
 * did not visit the page behind it, and a warning says so. The links of a page keep the sign-in they were asked with.
 */
export async function settleLinks(s: RunSession): Promise<void> {
  const links = new Map<string, string | undefined>();
  for (const f of s.findings) {
    const url = lostLink(f);
    if (url !== undefined && f.suppressedBy === undefined) links.set(url, s.plan.specs.find((spec) => spec.id === f.specId)?.frontmatter.auth ?? s.plan.crawl?.auth);
  }
  if (links.size === 0 || !isUp(s) || !mayAsk(s)) return;
  s.deps.log.info(`asking again for ${links.size === 1 ? '1 link that was' : `${links.size} links that were`} not reached`);
  await rest(s, Date.now());
  const answered = new Set<string>();
  for (const [url, auth] of links) {
    if (!mayAsk(s)) break;
    const { status } = await (await authFor(s, auth, s.plan.crawl?.auth !== undefined)).links.check(url, true);
    if (status === null) s.stayedLost.add(url);
    else if (status < 400) answered.add(url);
  }
  if (answered.size === 0) return;
  s.findings = s.findings.filter((f) => !answered.has(lostLink(f) ?? ''));
  const unvisited = s.plan.mode === 'crawl' ? '; a page behind such a link may not have been visited' : '';
  s.warnings.push(`${answered.size === 1 ? '1 link was' : `${answered.size} links were`} not reached at first, and answered when asked again${unvisited}`);
}
