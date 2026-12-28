// A 405 to a browser that is no fault of the page (D570): some sites answer it to automated visits only. The evidence is
// robots.txt, which closes the page to robots, or one plain GET of the same address outside the browser that is answered.
// With neither, the 405 stays the failure it is.
import { documentUrl } from './hash-page';
import { authFor } from './run-probes';
import type { RunSession } from './run-session';

const PLAIN_GET_TIMEOUT_MS = 10_000;

/** After a 429 anywhere in the run, no request is added to it. */
export const rateLimited = (s: RunSession): boolean =>
  s.rateLimited || s.refusals.statuses.has(429) || s.findings.some((f) => f.checkId === 'broken-links' && f.details?.['status'] === 429);

/** Whether a GET without the browser is answered with 2xx or 3xx. No redirect is followed and no sign-in is sent. */
async function answersPlainGet(s: RunSession, url: string): Promise<boolean> {
  try {
    const api = await (await authFor(s, undefined)).apiFor(url);
    const res = await api.get(url, { maxRedirects: 0, timeout: PLAIN_GET_TIMEOUT_MS, failOnStatusCode: false });
    const status = res.status();
    await res.dispose();
    if (status === 429) s.rateLimited = true;
    return status >= 200 && status < 400;
  } catch {
    // no answer is no evidence that only the browser was turned away, so the page stays a failure
    return false;
  }
}

/** Whether the 405 of the page at `address` is the site turning this automated visit away. One plain GET at most for an address. */
export function turnedAway(s: RunSession, address: string): Promise<boolean> {
  const url = documentUrl(address);
  const parsed = new URL(url);
  if (s.robots?.origin === parsed.origin && !s.robots.rules.allows(parsed)) return Promise.resolve(true);
  let asked = s.plainGets.get(url);
  if (asked === undefined) {
    if (rateLimited(s)) return Promise.resolve(false);
    s.plainGets.set(url, (asked = answersPlainGet(s, url)));
  }
  return asked;
}
