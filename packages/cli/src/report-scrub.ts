/**
 * The secret values a run knows, taken out of the free text and the addresses of its findings and pages (D416 8). The request
 * logs and page texts have them replaced as they are saved; the finding of the same request would still show the value. This
 * runs on the built report, so the fingerprints and group keys are those of the run's own words and do not change. Routes,
 * ids and file paths stay as they are.
 */
import type { Finding, Report } from '@smokejumper/core';

type Scrub = (text: string) => string;

/** `value` with every string in it scrubbed; the keys of an object are the check's own words and stay. */
function deep(value: unknown, scrub: Scrub): unknown {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map((item) => deep(item, scrub));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deep(item, scrub)]));
}

/** The details of a finding, scrubbed; `ruleId` is part of what an ignore entry and a comparison read, and is the check's own word. */
function detailsOf(details: Record<string, unknown>, scrub: Scrub): Record<string, unknown> {
  const scrubbed = deep(details, scrub) as Record<string, unknown>;
  return details.ruleId === undefined ? scrubbed : { ...scrubbed, ruleId: details.ruleId };
}

function findingOf(finding: Finding, scrub: Scrub): Finding {
  return {
    ...finding,
    message: scrub(finding.message),
    url: scrub(finding.url),
    ...(finding.urls ? { urls: finding.urls.map(scrub) } : {}),
    ...(finding.request ? { request: { ...finding.request, url: scrub(finding.request.url) } } : {}),
    ...(finding.selector !== undefined ? { selector: scrub(finding.selector) } : {}),
    ...(finding.details ? { details: detailsOf(finding.details, scrub) } : {}),
  };
}

export function scrubFound(report: Report, scrub: Scrub): Report {
  return {
    ...report,
    pages: report.pages.map((page) => ({ ...page, url: scrub(page.url) })),
    findings: report.findings.map((finding) => findingOf(finding, scrub)),
  };
}
