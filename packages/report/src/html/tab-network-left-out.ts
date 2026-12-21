/**
 * Why the failed-requests check does not list a failed request of the Network tab (F4). It leaves some out on purpose: a
 * request made ahead of time, and most requests to another site. A finding lists a request when it has the same page, screen
 * size, method, address and outcome, read as the finding's identity reads them (`normalizeTarget`), so a value the log
 * redacted or a build hash does not hide the match. Only that check is asked: another may name the same address, as
 * broken-links does for a link.
 */
import { normalizeTarget, type Finding, type Report } from '@smokejumper/core';
import { COPY } from './copy';
import type { NetworkCall, NetworkPage } from './extras';

const CHECK = 'failed-requests';
const CUT = '…';

/** The address of a finding's request as a `NetworkCall` writes it: with no host on the page's own site. */
function addressOf(url: string, pageOrigin: string | null): string | null {
  try {
    const u = new URL(url);
    const tail = u.pathname + u.search;
    return u.origin === pageOrigin ? tail : u.host + tail;
  } catch {
    return null;
  }
}

const originOf = (report: Report, page: NetworkPage): string | null => {
  const found = report.pages.find((p) => p.route === page.route && p.viewport === page.viewport);
  return found !== undefined && URL.canParse(found.url) ? new URL(found.url).origin : null;
};

const sameAddress = (call: NetworkCall, address: string): boolean =>
  call.path.endsWith(CUT) ? address.startsWith(call.path.slice(0, -CUT.length)) : normalizeTarget(address) === normalizeTarget(call.path);

/** A CORS block has no status and no error of its own, and its finding is about the address alone. */
function lists(finding: Finding, call: NetworkCall, origin: string | null): boolean {
  const request = finding.request;
  if (request === undefined) return false;
  const address = addressOf(request.url, origin);
  if (address === null || !sameAddress(call, address)) return false;
  if (request.status === undefined && request.failure === undefined) return true;
  const outcome = (r: { status?: number; failure?: string }) => (r.status !== undefined && r.status >= 400 ? String(r.status) : (r.failure ?? ''));
  return request.method === call.method && outcome(request) === outcome(call);
}

/** A key of `COPY.network.leftOut` and `leftOutShort`. */
export type LeftOut = keyof typeof COPY.network.leftOut;

function reasonFor(call: NetworkCall): LeftOut {
  if (call.path.startsWith('/')) return 'unlisted';
  return call.resourceType === 'fetch' || call.resourceType === 'xhr' ? 'otherCall' : 'otherSite';
}

/** Why no finding lists a failed request of `page`; `null` for one that a finding lists. */
export function leftOutReason(report: Report, page: NetworkPage, call: NetworkCall): LeftOut | null {
  // the `page` finding of the run is about this request
  if (call.pageDidNotLoad === true) return null;
  const origin = originOf(report, page);
  const listed = report.findings.some(
    (f) => f.source === CHECK && f.route === page.route && f.viewports.includes(page.viewport) && lists(f, call, origin),
  );
  if (listed) return null;
  const { looked } = report.run;
  return looked !== undefined && !looked.checks.includes(CHECK) ? 'checkOff' : reasonFor(call);
}
