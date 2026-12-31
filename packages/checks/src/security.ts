/**
 * The `security` check: the responses and the loaded page of one page pass, read passively and reduced at once to facts
 * that hold no cookie value (D287) and no header value but those a `missing-headers` finding shows (D564). Advisory: it never
 * gates and never throws.
 */
import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import { capText, isSignInAddress, redactText, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding, type SecurityFindingDetails } from '@smokejumper/core';
import { DEFAULT_LOGIN_PATHS, matchesPathGlobs, parseSecurityPattern, SECURITY_RULES, type SecurityRuleId, type Suppression } from '@smokejumper/spec';
import { evalInPage } from './in-page';
import {
  auditCookies,
  auditCors,
  auditDisclosure,
  auditDocumentHeaders,
  corsFacts,
  DEV_SERVER_HEADER_RULES,
  disclosedHeaders,
  documentFacts,
  hasDirective,
  MAX_SHOWN_PATH_CHARS,
  parseSetCookie,
  protectsHeaders,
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
import { isDomRead, MAX_DOM_URL_CHARS, MAX_DOM_URLS, readSecurityDom, SECURITY_DOM_HELPERS, type SecurityDomRead } from './security-dom';
import { shortenOpaque } from './url-credentials';

/** Said by a page that shows nothing the response headers would protect: a run of such pages judges no header. */
const CLEAR_OF_SECRETS = 'nothing-to-protect';
const NOTHING_TO_PROTECT = 'security: no header was judged: no page of this run, as it loaded, had a password field, a field for personal or payment data, a form that posts more than a search or a newsletter sign-up, or a session or sign-in cookie, outside frames, or the address of a sign-in';
/** A document answering 400 or more was not the page asked for. These two are how some apps answer their own routes. */
const ANSWERS_ITS_ROUTE = new Set([404, 410]);

export const HEADER_SETTLE_MS = 5000;
/** Longest the page may take to answer the DOM read: it runs in the page's own world, which the page can stall. */
export const DOM_READ_MS = 15_000;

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
    cors: corsFacts(headers, isPageOrigin ? SAME_ORIGIN : url.host, capText(shortenOpaque(redactText(url.pathname)), MAX_SHOWN_PATH_CHARS)),
    disclosed: isPageOrigin ? disclosedHeaders(headers) : [],
    document: isDocument ? documentFacts(headers) : null,
  };
}

/** The most characters of an error's text in a note: a page can make a read throw a message of any length. */
const MAX_NOTE_CHARS = 500;
const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? '';
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const inReportOrder = (a: SecurityIssue, b: SecurityIssue): number =>
  SECURITY_RULES.indexOf(a.ruleId) - SECURITY_RULES.indexOf(b.ruleId) || byText(a.target, b.target);

/** The most findings of one rule, and of all rules together, that one page lists; the rest are counted in a warning. */
export const MAX_FINDINGS_PER_RULE = 20;
export const MAX_FINDINGS_PER_PAGE = 60;

/**
 * The issues one page lists, and a note for each rule that has more. Within a rule the unsuppressed ones come first and,
 * among those, the ones with a secret of a known shape; the page takes every rule's first before any rule's second, so
 * no rule is crowded out. The order does not depend on the order the page made its requests in.
 */
function listedOf(issues: readonly SecurityIssue[], suppressions: readonly Suppression[]): { listed: SecurityIssue[]; notes: string[]; cutRules: SecurityRuleId[] } {
  const weight = (issue: SecurityIssue): number => (suppressionFor(issue, suppressions) ? 2 : 0) + (issue.extra?.kind ? 0 : 1);
  const byRule = SECURITY_RULES.map((rule) => ({
    rule,
    ranked: issues.filter((issue) => issue.ruleId === rule).sort((a, b) => weight(a) - weight(b) || byText(a.target, b.target)),
  }));
  const listed = byRule
    .flatMap(({ ranked }) => ranked.slice(0, MAX_FINDINGS_PER_RULE).map((issue, rank) => ({ issue, rank })))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_FINDINGS_PER_PAGE)
    .map(({ issue }) => issue);
  const kept = new Set(listed);
  const left = byRule.map(({ rule, ranked }) => ({ rule, left: ranked.filter((issue) => !kept.has(issue)).length })).filter(({ left: n }) => n > 0);
  const notes = left.map(
    ({ rule, left: n }) => `security: ${rule}: ${n} more finding(s) on this page are not listed (at most ${MAX_FINDINGS_PER_RULE} per rule and ${MAX_FINDINGS_PER_PAGE} per page)`,
  );
  return { listed: listed.sort(inReportOrder), notes, cutRules: left.map(({ rule }) => rule) };
}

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
  private mayHoldCookie = false;
  /** What the page's last document answered. */
  private documentStatus = 0;
  private readonly requestUrls = new Set<string>();
  /** The request URLs that are not a navigation of the page itself: what `mixed-content` may name. */
  private readonly loadedUrls = new Set<string>();
  private readonly consoleTexts: string[] = [];
  private consoleChars = 0;
  private consoleCut = false;
  /** The rules whose findings past 20 for the rule or 60 for the page were left out of the list (`capped`). */
  private cutRules: SecurityRuleId[] = [];
  /** The check answered from part of what the page holds: the page HTML past 2 MB, a DOM read that failed, or `evaluate` without `collect`. */
  private partial = false;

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
      if (isDocument) this.documentStatus = status;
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
      const read = await this.readDom(page);
      if (isDomRead(read, MAX_SCANNED_HTML_CHARS)) this.dom = read;
      else this.unreadPage('it gave an unexpected result');
    } catch (e) {
      this.unreadPage(capText(firstLine(e), MAX_NOTE_CHARS));
    }
    this.mayHoldCookie = await this.holdsSignInCookie(page);
    if (this.dom?.truncated) {
      this.notes.push('security: the page HTML is over 2 MB; only the first 2 MB were scanned');
      this.partial = true;
    }
  }

  /**
   * Whether the browser holds a session cookie for the page, or cannot be asked. Only an HttpOnly one counts: no script can
   * set that.
   */
  private async holdsSignInCookie(page: Page): Promise<boolean> {
    try {
      const held = await page.context().cookies(this.pageUrl);
      return held.some((cookie) => {
        const facts = cookie.httpOnly ? parseSetCookie(`${cookie.name}=${cookie.value}; HttpOnly`) : null;
        return facts !== null && protectsHeaders(facts);
      });
    } catch {
      return true; // the context is gone: it cannot tell
    }
  }

  private unreadPage(why: string): void {
    this.notes.push(`security: the page could not be read: ${why}`);
    this.partial = true;
  }

  private async readDom(page: Page): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`it gave no answer in ${DOM_READ_MS} ms`)), DOM_READ_MS);
    });
    try {
      return await Promise.race([evalInPage(page, readSecurityDom, { maxChars: MAX_SCANNED_HTML_CHARS, maxUrls: MAX_DOM_URLS, maxUrlChars: MAX_DOM_URL_CHARS }, SECURITY_DOM_HELPERS), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One rule that throws must not drop what the others found, nor fail the pass. */
  private audit(rule: SecurityIssue['ruleId'], run: () => SecurityIssue[]): SecurityIssue[] {
    try {
      return run();
    } catch (e) {
      this.notes.push(`security: ${rule}: no findings, the rule failed: ${capText(firstLine(e), MAX_NOTE_CHARS)}`);
      return [];
    }
  }

  async evaluate(): Promise<RawFinding[]> {
    if (!this.collected) {
      this.partial = true;
      await this.settle();
    }
    try {
      const rules = this.ctx.security?.rules;
      const issues = this.issues().filter((issue) => rules?.[issue.ruleId] !== false);
      const { listed, notes, cutRules } = listedOf(issues, this.ctx.suppressions);
      this.notes.push(...notes);
      this.cutRules = cutRules;
      return listed.map((issue) => this.toFinding(issue));
    } catch (e) {
      // a throw would mark the pass incomplete and change the exit code, which an advisory check must not do
      this.notes.push(`security: no findings, the check failed: ${capText(firstLine(e), MAX_NOTE_CHARS)}`);
      return [];
    }
  }

  private issues(): SecurityIssue[] {
    const read = this.responses.filter(Boolean);
    const document = read.findLast((r) => r.document !== null)?.document;
    const isHttps = this.pageUrl.startsWith('https:');
    const page = { isHttps, devServer: this.ctx.devServer };
    const dom = this.dom;
    return [
      ...this.audit('secret-in-url', () => auditRequestUrls([...this.requestUrls], { pageOrigin: this.ctx.origin, apiOrigins: this.ctx.apiOrigins ?? [] })),
      ...this.audit('secret-in-page', () => auditPageText({ html: dom?.html ?? '', consoleTexts: this.consoleTexts, ignoredText: dom?.ignoredText ?? '' })),
      ...this.audit('mixed-content', () =>
        auditMixedContent({
          pageUrl: this.pageUrl,
          upgradesInsecure: (dom?.metaUpgrades ?? false) || hasDirective(document?.csp ?? '', 'upgrade-insecure-requests'),
          subresources: dom?.subresources ?? [],
          formActions: dom?.formActions ?? [],
          requests: [...this.loadedUrls],
        }),
      ),
      // without the DOM a meta policy is unknown, so nothing is claimed
      ...this.audit('missing-headers', () =>
        document && dom ? auditDocumentHeaders(document, { ...page, ...dom }).map((issue) => ({ ...issue, extra: { headers: [...document.headers] } })) : [],
      ),
      ...this.audit('cookie-flags', () => auditCookies(read.flatMap((r) => r.cookies), isHttps)),
      ...this.audit('open-cors', () => auditCors(read.flatMap((r) => r.cors ?? []))),
      ...this.audit('server-disclosure', () => auditDisclosure(new Set(read.flatMap((r) => r.disclosed)))),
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

  /**
   * `nothing-to-protect` for a page that was read and showed nothing: a pass with no sign-in of its own, no password,
   * personal or payment field and no form that sends, no session or sign-in cookie of its origin, and no address of a
   * sign-in, whose page may hold links to identity providers
   * only. What could not be read says nothing, and neither does an error page: see `runRules`.
   */
  runFacts(): string[] {
    if (this.documentStatus >= 400 && !ANSWERS_ITS_ROUTE.has(this.documentStatus)) return [];
    const clear = this.ctx.anonymous === true && this.dom?.protects === false && !this.mayHoldCookie && !this.responses.some((response) => response.cookies.some(protectsHeaders));
    const loginPaths = this.ctx.loginPaths ?? DEFAULT_LOGIN_PATHS;
    // asked last: the page that was read has an address, one that was not may have none
    return clear && ![this.ctx.url, this.pageUrl].some((address) => isSignInAddress(address, loginPaths)) ? [CLEAR_OF_SECRETS] : [];
  }

  /**
   * The rules that have findings left out of the list (past 20 for a rule, or 60 for the page), and `security` itself when the check
   * answered from part of its data: the page HTML past 2 MB, a DOM read that failed, console messages that were cut, or response
   * headers that could not be read. Read after `evaluate`.
   */
  capped(): string[] {
    const partial = this.partial || this.consoleCut || this.failedReads + this.pending.size > 0;
    return [...this.cutRules, ...(partial ? ['security'] : [])];
  }
}

export const security: CheckPlugin = {
  id: 'security',
  listener: false,
  // advisory: its notes say what it could not read (D287), and what it reads from responses it holds without the page (D292)
  needsPage: false,
  /**
   * The rules the config switches off, and the header rules a dev server is not asked for (`DEV_SERVER_HEADER_RULES`, which
   * `auditDocumentHeaders` applies itself): a part of `missing-headers` is `missing-headers:<subject>`, and none is listed when the
   * whole rule is off.
   */
  rulesOff(run) {
    const switchedOff = SECURITY_RULES.filter((rule) => run.security?.rules[rule] === false);
    const parts = run.devServer && !switchedOff.includes('missing-headers') ? DEV_SERVER_HEADER_RULES.map((subject) => `missing-headers:${subject}`) : [];
    return [...switchedOff, ...parts];
  },
  runRules: [{ rule: 'missing-headers', clear: CLEAR_OF_SECRETS, why: NOTHING_TO_PROTECT }],
  create: (ctx) => new SecuritySession(ctx),
};
