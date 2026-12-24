/**
 * Which anomaly only says again what a code check of the run says. A code finding is in the report already, with the
 * request and the number, so such an anomaly adds nothing. The match is on what the finding records (its check, its
 * request, its route and widths), never on the words of its message, and it is narrow on purpose: in doubt the anomaly
 * stays, for a dropped one is lost and a doubled one only costs a line.
 */
import type { Anomaly, Finding } from '@smokejumper/core';

type Fault = 'duplicate' | 'failed' | 'uncached' | 'uncompressed' | 'slow';

/** What a title says is wrong. A title that says none of these, or two of them, is more than one check says. */
const SAID: Record<Fault, RegExp> = {
  duplicate: /\b(twice|two times|\d+ times|duplicated?|repeated(ly)?)\b/i,
  failed: /\b(404|410|(answers?|returns?|status) (with )?[45]\d\d|fails?|failed|not found|is missing|broken)\b/i,
  uncached: /\b(cache-control|no-store|cached?|caching)\b/i,
  uncompressed: /\b(uncompressed|compression|compressed|gzip|brotli)\b/i,
  slow: /\b(slow(ly)?|takes? [\d.]+ ?(ms|s|seconds?))\b/i,
};

/** A title of two clauses claims something beside the fault of the check. */
const TWO_CLAUSES = /;|\b(and|but)\b/i;

/** The kinds that say more than any one check does: what got worse since a run, and a call made once per item. */
const MORE_THAN_A_CHECK: ReadonlySet<Anomaly['kind']> = new Set(['regression', 'n-plus-one', 'waterfall', 'purpose-mismatch']);

const PERF_FAULTS: Record<string, Fault> = { 'no-cache-static': 'uncached', 'uncompressed-text': 'uncompressed', 'slow-api': 'slow', 'slow-request': 'slow' };

function faultOf(finding: Finding): Fault | undefined {
  if (finding.source === 'duplicate-requests') return 'duplicate';
  if (finding.source === 'failed-requests') return 'failed';
  return finding.source === 'perf' ? PERF_FAULTS[String(finding.details?.ruleId)] : undefined;
}

function addressOf(finding: Finding): URL | undefined {
  const url = finding.request?.url ?? finding.details?.url;
  return typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
}

/** The pack's own files, which a text names to say where it looked, not what it speaks of. */
const PACK_FILE = /\b(requests|screenshots|analysis)\/[^\s"'`()<>,;]*\.(json|png|md)\b/g;

/** The ways a text names a request, tried in this order, each taken out before the next: an address, a path, a file name. */
const NAMES: ReadonlyArray<{ pattern: RegExp; isName: (name: string, at: URL) => boolean }> = [
  { pattern: /\bhttps?:\/\/[^\s"'`()<>,;]*[\w\-~%=&/]/g, isName: (name, at) => URL.canParse(name) && new URL(name).href === at.href },
  { pattern: /(?<![\w.])\/[\w\-.~%@:/?=&+#]*[\w\-~%=&/]/g, isName: (name, at) => name === `${at.pathname}${at.search}` },
  { pattern: /\b[\w\-.]+\.(avif|css|gif|html|ico|jpe?g|js|json|mp4|php|png|svg|ttf|txt|webm|webp|woff2?|xml)\b/g, isName: (name, at) => at.pathname.endsWith(`/${name}`) },
];

/** Whether the text names the request at `address` and no other. The route of the anomaly is its page, not a request. */
function namesOnly(text: string, address: URL, route: string): boolean {
  let rest = text.replace(PACK_FILE, ' ');
  let named = 0;
  for (const { pattern, isName } of NAMES) {
    for (const [name] of rest.matchAll(pattern)) {
      if (isName(name, address)) named += 1;
      else if (name !== route) return false;
    }
    rest = rest.replace(pattern, ' ');
  }
  return named > 0;
}

/** The code finding `anomaly` only says again, or undefined: it says more, something else, or of something else. */
export function codeRepeatOf(anomaly: Anomaly, findings: readonly Finding[]): Finding | undefined {
  if (MORE_THAN_A_CHECK.has(anomaly.kind) || TWO_CLAUSES.test(anomaly.title)) return undefined;
  const faults = (Object.keys(SAID) as Fault[]).filter((fault) => SAID[fault].test(anomaly.title));
  if (faults.length !== 1) return undefined;
  return findings.find((finding) => {
    if (finding.status === 'suppressed' || finding.route !== anomaly.route || faultOf(finding) !== faults[0]) return false;
    if (anomaly.viewport !== undefined && !finding.viewports.includes(anomaly.viewport)) return false;
    const address = addressOf(finding);
    return address !== undefined && namesOnly(`${anomaly.title}\n${anomaly.evidence}\n${anomaly.cause}`, address, anomaly.route);
  });
}
