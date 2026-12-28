import { redactText } from './redact';
import { PoolFailure } from './run-pool';
import { stoppedByRefusals } from './refusal';
import type { RunSession } from './run-session';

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
  /** runs the pass again; the error of its page when that was not reached again, and how to record it */
  again(): Promise<{ error: string | null; record(note?: string): PassLinks }>;
  /** records the pass as it was */
  record(): PassLinks;
}

/** After this many addresses that stay lost the site is taken to be down, and no other is asked for again. */
const MAX_LOST = 3;

/** An answer that never came, or a connection that broke: not a certificate, a download or a loop of redirects. */
const LOST = /net::ERR_(?:CONNECTION_|TIMED_OUT|NETWORK_|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|SOCKET_)|\bTimeout \d+ms exceeded/;

/** The error of a page that was not reached, or null. */
export function lostPage(result: PassOutcome): string | null {
  const message = result.findings.find((f) => f.checkId === 'page' && f.target === 'unreachable')?.message;
  return message !== undefined && LOST.test(message) ? message.replace(/^Page did not load: /, '') : null;
}

/** The result of a second try, with the one line that says it was needed. */
export function withNote<R extends PassOutcome>(result: R, note: string | undefined): R {
  return note === undefined ? result : { ...result, warnings: [note, ...result.warnings] };
}

/**
 * Asks once more for each page that was not reached, now that the other pages are done (D633): a connection of this
 * computer that broke for a minute is no fault of the site. Not when no page of the run loaded, for then the app is down,
 * nor once three addresses stayed lost, the time is up, or `again` is false (the run broke off): then what the first try
 * said counts. The links the passes read.
 */
export async function settleUnreached(s: RunSession, again: boolean): Promise<PassLinks[]> {
  const waiting = s.unreached.splice(0);
  const lost = new Set<string>();
  const read: PassLinks[] = [];
  for (const pass of waiting) {
    const isWorthIt = again && !lost.has(pass.url) && lost.size < MAX_LOST && Date.now() < s.plan.deadline && !stoppedByRefusals(s.refusals) && s.pages.some((p) => p.status !== null);
    if (!isWorthIt) {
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
    if (second.error !== null) lost.add(pass.url);
    read.push(second.record(second.error === null ? `did not load at first, and loaded when it was asked for again after the other pages: ${redactText(pass.error)}` : undefined));
  }
  return read;
}
