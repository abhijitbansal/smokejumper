/**
 * The `security` check: the responses and the loaded page of one page pass, read passively and reduced at once to facts
 * that hold no header value and no cookie value (D287). Advisory: it never gates and never throws.
 */
import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import { redactText, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding, type SecurityFindingDetails } from '@smokejumper/core';
import { matchesPathGlobs, parseSecurityPattern, SECURITY_RULES, type Suppression } from '@smokejumper/spec';
import { evalInPage } from './in-page';
import {
  auditCookies,
  auditCors,
  auditDisclosure,
  auditDocumentHeaders,
  corsFacts,
  disclosedHeaders,
  documentFacts,
  hasDirective,
  parseSetCookie,
  SAME_ORIGIN,
  type CookieFacts,
  type CorsFacts,
  type DocumentFacts,
  type HeaderEntry,
  type SecurityIssue,
} from './security-audits';
import {
  auditMixedContent,
  auditPageText,
  auditRequestUrls,
  MAX_CONSOLE_CHARS,
  MAX_CONSOLE_MESSAGE_CHARS,
  MAX_CONSOLE_MESSAGES,
  MAX_SCANNED_HTML_CHARS,
} from './security-content';
import { isDomRead, MAX_DOM_URLS, readSecurityDom, type SecurityDomRead } from './security-dom';
import { shortenOpaque } from './url-credentials';

export const HEADER_SETTLE_MS = 5000;

/** What is kept of one response; the header array it was read from is dropped. */
interface ResponseFacts {
  cookies: CookieFacts[];
  cors: CorsFacts | null;
  disclosed: string[];
  document: DocumentFacts | null;
}

/** Which of a response's facts are asked for: known when it arrives, before its headers are read. */
interface ResponseKind {
  url: URL;
  isPageOrigin: boolean;
  isDocument: boolean;
}

function factsOf(headers: readonly HeaderEntry[], { url, isPageOrigin, isDocument }: ResponseKind): ResponseFacts {
  const cookieLines = headers.filter((h) => h.name.toLowerCase() === 'set-cookie').flatMap((h) => h.value.split('\n'));
  return {
    cookies: isPageOrigin ? cookieLines.flatMap((line) => parseSetCookie(line) ?? []) : [],
    // an API origin is named by its host (D211); a secret in the path is masked, an opaque run goes
    cors: corsFacts(headers, isPageOrigin ? SAME_ORIGIN : url.host, shortenOpaque(redactText(url.pathname))),
    disclosed: isPageOrigin ? disclosedHeaders(headers) : [],
    document: isDocument ? documentFacts(headers) : null,
  };
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? '';
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const inReportOrder = (a: SecurityIssue, b: SecurityIssue): number =>
  SECURITY_RULES.indexOf(a.ruleId) - SECURITY_RULES.indexOf(b.ruleId) || byText(a.target, b.target);

/** The first `checks.security.ignore` entry that names the issue's rule and, when it has a glob, matches its subject. */
function suppressionFor(issue: SecurityIssue, suppressions: readonly Suppression[]): Suppression | undefined {
  return suppressions.find((s) => {
    const { rule, glob } = parseSecurityPattern(s.pattern);
    return rule === issue.ruleId && (glob === undefined || matchesPathGlobs([glob], issue.subject, { nocase: true }));
  });
}

class SecuritySession implements CheckSession {
  private readonly notes: string[] = [];
  /** In the order the responses arrived, whatever order their header reads settle in. */
  private readonly responses: ResponseFacts[] = [];
  private readonly pending = new Set<Promise<void>>();
  private arrived = 0;
  private failedReads = 0;
  private collected = false;
  /** The URL the page ended on; empty until `collect` ran. */
  private pageUrl = '';
  private dom: SecurityDomRead | null = null;
  private readonly requestUrls = new Set<string>();
  /** The request URLs that are not a navigation of the page itself: what `mixed-content` may name. */
  private readonly loadedUrls = new Set<string>();
  private readonly consoleTexts: string[] = [];
  private consoleChars = 0;
  private consoleCut = false;

  constructor(private readonly ctx: CheckContext) {}

  async setup(page: Page): Promise<void> {
    page.on('response', (response) => this.onResponse(page, response));
    page.on('request', (request) => this.onRequest(page, request));
    page.on('console', (message) => this.onConsole(message));
  }

  private onConsole(message: ConsoleMessage): void {
    if (this.consoleTexts.length >= MAX_CONSOLE_MESSAGES) return;
    const text = message.text();
    const kept = text.slice(0, Math.min(MAX_CONSOLE_MESSAGE_CHARS, MAX_CONSOLE_CHARS - this.consoleChars));
    if (kept.length < text.length) this.consoleCut = true;
    this.consoleChars += kept.length;
    this.consoleTexts.push(kept);
  }

  private onRequest(page: Page, request: Request): void {
    this.requestUrls.add(request.url());
    try {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) return;
    } catch {
      // a request with no frame (a service worker) is not a navigation of the page
    }
    this.loadedUrls.add(request.url());
  }

  /** Synchronous and never throws: it only decides what to read, and starts the read. */
  private onResponse(page: Page, response: Response): void {
    try {
      const url = new URL(response.url());
      const isPageOrigin = url.origin === this.ctx.origin;
      if (!isPageOrigin && !(this.ctx.apiOrigins ?? []).includes(url.origin)) return;
      const request = response.request();
      const status = response.status();
      const isDocument = isPageOrigin && request.isNavigationRequest() && request.frame() === page.mainFrame() && (status < 300 || status > 399);
      this.readHeaders(response, { url, isPageOrigin, isDocument });
    } catch {
      this.failedReads += 1;
    }
  }

  private readHeaders(response: Response, kind: ResponseKind): void {
    const order = this.arrived++;
    const read: Promise<void> = response
      .headersArray()
      .then((headers) => void (this.responses[order] = factsOf(headers, kind)))
      .catch(() => void (this.failedReads += 1));
    this.pending.add(read);
    void read.finally(() => this.pending.delete(read));
  }

  /** Waits for the reads that are pending, at most `HEADER_SETTLE_MS`. */
  private async settle(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => (timer = setTimeout(resolve, HEADER_SETTLE_MS)));
    await Promise.race([Promise.all(this.pending), deadline]);
    clearTimeout(timer);
  }

  async collect(page: Page): Promise<void> {
    this.collected = true;
    await this.settle();
    this.pageUrl = page.url();
    try {
      const read: unknown = await evalInPage(page, readSecurityDom, { maxChars: MAX_SCANNED_HTML_CHARS, maxUrls: MAX_DOM_URLS });
      if (isDomRead(read)) this.dom = read;
      else this.notes.push('security: the page could not be read: it gave an unexpected result');
    } catch (e) {
      this.notes.push(`security: the page could not be read: ${redactText(firstLine(e))}`);
    }
    if (this.dom?.truncated) this.notes.push('security: the page HTML is over 2 MB; only the first 2 MB were scanned');
  }

  async evaluate(): Promise<RawFinding[]> {
    if (!this.collected) await this.settle();
    try {
      const rules = this.ctx.security?.rules;
      return this.issues()
        .filter((issue) => rules?.[issue.ruleId] !== false)
        .sort(inReportOrder)
        .map((issue) => this.toFinding(issue));
    } catch (e) {
      // a throw would mark the pass incomplete and change the exit code, which an advisory check must not do
      this.notes.push(`security: no findings, the check failed: ${redactText(firstLine(e))}`);
      return [];
    }
  }

  private issues(): SecurityIssue[] {
    const read = this.responses.filter(Boolean);
    const document = read.findLast((r) => r.document !== null)?.document;
    const isHttps = this.pageUrl.startsWith('https:');
    const page = { isHttps, devServer: this.ctx.devServer };
    return [
      ...auditRequestUrls([...this.requestUrls], { pageOrigin: this.ctx.origin, apiOrigins: this.ctx.apiOrigins ?? [] }),
      ...auditPageText({ html: this.dom?.html ?? '', consoleTexts: this.consoleTexts, ignoredText: this.dom?.ignoredText ?? '' }),
      ...auditMixedContent({
        pageUrl: this.pageUrl,
        upgradesInsecure: (this.dom?.metaUpgrades ?? false) || hasDirective(document?.csp ?? '', 'upgrade-insecure-requests'),
        subresources: this.dom?.subresources ?? [],
        formActions: this.dom?.formActions ?? [],
        requests: [...this.loadedUrls],
      }),
      // without the DOM a meta policy is unknown, so nothing is claimed
      ...(document && this.dom ? auditDocumentHeaders(document, { ...page, ...this.dom }) : []),
      ...auditCookies(read.flatMap((r) => r.cookies), isHttps),
      ...auditCors(read.flatMap((r) => r.cors ?? [])),
      ...auditDisclosure(new Set(read.flatMap((r) => r.disclosed))),
    ];
  }

  private toFinding(issue: SecurityIssue): RawFinding {
    const details: SecurityFindingDetails = { ruleId: issue.ruleId, subject: issue.subject, ...issue.extra, devServer: this.ctx.devServer };
    const suppressedBy = suppressionFor(issue, this.ctx.suppressions);
    return {
      checkId: 'security',
      severity: issue.severity,
      gating: false,
      message: issue.message,
      // a fingerprint holds no rule, so the target does: two rules may name one host, path or name
      target: `${issue.ruleId} ${issue.target}`,
      details: { ...details },
      ...(suppressedBy ? { suppressedBy } : {}),
    };
  }

  warnings(): string[] {
    const unread = this.failedReads + this.pending.size;
    return [
      ...this.notes,
      ...(this.consoleCut ? ['security: console messages over 20,000 characters, or 2 MB in all, were cut before the scan'] : []),
      ...(unread > 0 ? [`security: response headers of ${unread} response(s) could not be read`] : []),
    ];
  }
}

export const security: CheckPlugin = {
  id: 'security',
  listener: false,
  create: (ctx) => new SecuritySession(ctx),
};
