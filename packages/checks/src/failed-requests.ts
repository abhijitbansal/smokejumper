import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import {
  matchesRequestPattern,
  parseRequestPattern,
  type ParsedRequestPattern,
  type Suppression,
} from '@smokejumper/spec';
import { maskImagePath, MAX_FOLDED_TEXTS, redactText, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding, type Severity } from '@smokejumper/core';
import { brokenImages, canComeIntoView } from './broken-images';
import { asOneFinding } from './folded';
import { evalInPage } from './in-page';
import { isOwnSite } from './own-site';

// a journey opens its page in the phase of its first step, which acts only once the page is loaded
const FIRST_STEP = /^flow:[^:]+:0$/;
const HIGH_TYPES = new Set(['document', 'script', 'stylesheet', 'fetch', 'xhr']);
// how another site turns away a browser that it takes for automated, while a visitor gets the file (D454)
const REFUSED_STATUSES: ReadonlySet<number> = new Set([403, 429]);
const REFUSED_FAILURE = /^net::ERR_(?:HTTP2_PROTOCOL_ERROR|CONNECTION_RESET|EMPTY_RESPONSE)$/;
const REFUSED_NOTE = ' (not gating: the other site may refuse automated browsers; open the page yourself to check)';
// a file of another site that came when it was asked for again: the server was busy for a moment (D531)
const CAME_NOTE = ' (not gating: the other site gave the file when it was asked again)';
const ASK_AGAIN_MS = 5000;
const MAX_ASKED_AGAIN = 10;
const ANONYMOUS_NOTE = ' (not gating: the run has no sign-in, and a server may rightly answer 401 to an anonymous visitor)';
const IMAGE_NOTE = ' (not gating: an image of another site; open the page to see the gap)';
// the failure of a request that was stopped on this side, by an extension or by the run itself
const BLOCKED_HERE = 'net::ERR_BLOCKED_BY_CLIENT';
// the page pass bounds a check's read of the page and the flow pass does not, so this read bounds itself
const IMAGE_READ_MS = 5000;
const MAX_REASON_CHARS = 200;
// the addresses by which an app asks who is signed in, by the last part or two of their path
const WHO_IS_SIGNED_IN = /\/(?:me|session|whoami|who-am-i|user|current[-_]?user|auth\/(?:status|session))(?:\.json)?\/?$/i;
// fewer characters than this is a blank page, a loader or a bare "Unauthorized": the page did not render normally
const RENDERED_CHARS = 20;
const PAGE_READ_MS = 5000;
// a request with one of these changes nothing on the server, so it cannot have signed anyone in
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
// the headers by which a script shows the server who the visitor is; a CSRF token is none, an anonymous page sends it too
const CREDENTIAL_HEADERS = ['authorization', 'x-auth-token', 'x-access-token', 'x-session-token'];
// what a script sends as `authorization` when it has nothing to send: an empty value, a scheme alone, or a scheme with the
// word for a missing value. A value that is one unknown word may be a key, so it counts as a credential
const EMPTY_AUTHORIZATION = /^(?:|bearer|basic|token|apikey|digest|jwt|oauth|(?:\S+\s+)?(?:null|undefined))$/i;
const holdsCredential = (headers: Record<string, string>, name: string): boolean => {
  const value = headers[name];
  return value !== undefined && (name !== 'authorization' || !EMPTY_AUTHORIZATION.test(value.trim()));
};
const CORS_URL = /Access to (?:fetch|XMLHttpRequest) at '([^']+)'/;

interface Seen {
  target: string;
  message: string;
  severity: Severity;
  gating: boolean;
  request: { method: string; url: string; status?: number; resourceType?: string; failure?: string };
  /** The address as the finding gives it, when it is not the one asked for: `request.url` is what a spec is matched against. */
  shownUrl?: string;
  phase: string;
  cors?: boolean;
  /** The 401 that a visitor who is not signed in gets when the app asks who is. */
  asksWho?: boolean;
  /** The page raised an uncaught error after this answer was heard, so the app may not have taken it well. */
  threwAfter?: boolean;
  /** A script of another origin that its server answered with an error. */
  otherScript?: boolean;
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

/** An address of another site as a finding gives it: a part of its path that may be a token is masked. */
function shownImage(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${maskImagePath(u.pathname)}${u.search}`;
  } catch {
    return url;
  }
}

/**
 * A request to another origin in a target: the host (and port) without the scheme, then the path. A leading
 * `scheme://host` is stripped by `normalizeTarget`, so the full URL would give the same fingerprint as the same path on
 * the page's own origin (D211).
 */
function hostAndPath(url: string): string {
  try {
    return new URL(url).host + pathOf(url);
  } catch {
    return url;
  }
}

/** The address an element asked for: the first of the redirects that led to the request. */
function askedFor(req: Request): string {
  let first = req;
  for (let before = req.redirectedFrom?.(); before; before = before.redirectedFrom()) first = before;
  return first.url();
}

/** The most redirects the second request goes along with. */
const MAX_MOVES = 5;

/**
 * Whether the file at `url` comes now. It is asked for outside the browser, so no other check hears of it, and without a
 * cookie or any other header of the visitor. The guards of the browser do not hold there, so it stays on the origin that the
 * page asked: a redirect to another one is not followed and counts as no file.
 */
async function comesNow(url: string, userAgent: string | undefined): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(ASK_AGAIN_MS);
    let at = new URL(url);
    for (let moves = 0; moves <= MAX_MOVES; moves++) {
      const res = await fetch(at, { headers: userAgent === undefined ? {} : { 'user-agent': userAgent }, signal, redirect: 'manual' });
      await res.body?.cancel();
      const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (to === null) return res.ok;
      const next = new URL(to, at);
      if (next.origin !== at.origin) return false;
      at = next;
    }
    return false;
  } catch {
    // no answer is a second failure, and the finding stays as it is
    return false;
  }
}

function isPrefetch(req: { headers(): Record<string, string> }): boolean {
  const h = req.headers();
  return (
    (h['purpose'] ?? '').toLowerCase() === 'prefetch' ||
    (h['sec-purpose'] ?? '').toLowerCase().includes('prefetch') ||
    h['next-router-prefetch'] === '1'
  );
}

/** What happened to one target, by the message of it: a rule of the config must cover each one. */
interface Target {
  texts: Map<string, Seen>;
  /** More distinct messages than `MAX_FOLDED_TEXTS` were seen. */
  more: boolean;
}

class FailedRequestsSession implements CheckSession {
  private readonly seen = new Map<string, Target>();
  private readonly patterns: Array<{ suppression: Suppression; parsed: ParsedRequestPattern }> = [];
  /** The requests that left with no credential of their own, while nothing could have signed the visitor in. */
  private readonly beforeSignIn = new WeakSet<Request>();
  /** Failed images of another origin, by the address asked for: reported only when the page shows a gap for one. */
  private readonly images = new Map<string, Seen>();
  /** Scripts and stylesheets of another site that a server error kept away, with the browser's name for itself: asked for once more. */
  private readonly toAskAgain = new Map<Seen, string | undefined>();
  /** Why the page did not say which images stand empty. */
  private unreadImages: string | undefined;
  /** The pass has sent the app a request that may have signed the visitor in, or one that shows a visitor who is. */
  private mayBeSignedIn = false;
  /** The tab has left for a new document that is not loaded yet. */
  private opening = false;
  /** What the last document of the page answered, and whether the page showed its content when it was read. */
  private documentStatus = 0;
  private rendered = false;
  /** The page was read and showed nothing. */
  private blank = false;
  /** Why the page did not say whether it shows its content. */
  private unreadPage: string | undefined;

  constructor(private readonly ctx: CheckContext) {
    for (const suppression of ctx.suppressions) {
      try {
        this.patterns.push({ suppression, parsed: parseRequestPattern(suppression.pattern) });
      } catch {
        // invalid patterns are rejected when the spec is parsed
      }
    }
  }

  private add(entry: Seen): void {
    const target = this.seen.get(entry.target) ?? { texts: new Map<string, Seen>(), more: false };
    this.seen.set(entry.target, target);
    if (target.texts.has(entry.message)) return;
    if (target.texts.size >= MAX_FOLDED_TEXTS) target.more = true;
    else target.texts.set(entry.message, entry);
  }

  /** Keeps a failed image of another origin until the page can say whether it shows a gap. */
  private holdImage(req: Request, outcome: string, extra: { status?: number; failure?: string }): void {
    const asked = askedFor(req);
    if (extra.failure === BLOCKED_HERE || this.images.has(asked)) return;
    const own = (this.ctx.apiOrigins ?? []).includes(new URL(req.url()).origin);
    const shownUrl = shownImage(req.url());
    this.images.set(asked, {
      target: `${req.method()} ${hostAndPath(req.url())} ${outcome}`,
      message: `Cross-origin image ${shownUrl} failed: ${outcome}${own ? '' : IMAGE_NOTE}`,
      severity: 'medium',
      gating: own,
      request: { method: req.method(), url: req.url(), resourceType: 'image', ...extra },
      shownUrl,
      phase: this.ctx.phase(),
    });
  }

  /**
   * Cross-origin scripts and stylesheets break the page, and an image that leaves a gap is missed; other cross-origin
   * failures (beacons, analytics, tracking pixels) stay ignored (R2). One that another site refused us is advisory; an
   * origin of `apiOrigins` is the app's own, and there it gates. One that a server error kept away is asked for once more.
   */
  private addCrossOrigin(req: Request, outcome: string, extra: { status?: number; failure?: string }): void {
    const type = req.resourceType();
    if (type === 'image') this.holdImage(req, outcome, extra);
    if (type !== 'script' && type !== 'stylesheet') return;
    const own = (this.ctx.apiOrigins ?? []).includes(new URL(req.url()).origin);
    const refused =
      !own &&
      (REFUSED_STATUSES.has(extra.status ?? 0) || REFUSED_FAILURE.test(extra.failure ?? ''));
    const entry: Seen = {
      target: `${req.method()} ${hostAndPath(req.url())} ${outcome}`,
      message: `Cross-origin ${type} ${req.url()} failed: ${outcome}${refused ? REFUSED_NOTE : ''}`,
      severity: 'medium',
      gating: !refused,
      request: { method: req.method(), url: req.url(), resourceType: type, ...extra },
      phase: this.ctx.phase(),
      ...(type === 'script' && extra.status !== undefined ? { otherScript: true } : {}),
    };
    this.add(entry);
    const isStored = this.seen.get(entry.target)?.texts.get(entry.message) === entry;
    if (isStored && !own && (extra.status ?? 0) >= 500 && req.method() === 'GET') this.toAskAgain.set(entry, req.headers()['user-agent']);
  }

  /** The file that comes at the second request is advice under a text of its own, so that a failure in a later step is heard. */
  private async askAgain(): Promise<void> {
    const asked = [...this.toAskAgain].slice(0, MAX_ASKED_AGAIN);
    this.toAskAgain.clear();
    const came = await Promise.all(asked.map(([entry, userAgent]) => comesNow(entry.request.url, userAgent)));
    for (const [i, [entry]] of asked.entries()) {
      if (came[i] !== true) continue;
      this.seen.get(entry.target)?.texts.delete(entry.message);
      this.add({ ...entry, message: `${entry.message}${CAME_NOTE}`, gating: false });
    }
  }

  /** A fetch or XHR to an origin named in apiOrigins (D154): reported like a same-origin one, with the host and path in the target (D211). */
  private addApiOrigin(
    req: { method(): string; url(): string; resourceType(): string },
    outcome: string,
    detail: string,
    extra: { status?: number; failure?: string },
  ): boolean {
    const type = req.resourceType();
    if ((type !== 'fetch' && type !== 'xhr') || !(this.ctx.apiOrigins ?? []).includes(new URL(req.url()).origin)) return false;
    this.add({
      target: `${req.method()} ${hostAndPath(req.url())} ${outcome}`,
      message: `${req.method()} ${req.url()} ${detail} (${type}) on an API origin`,
      severity: 'high',
      gating: true,
      request: { method: req.method(), url: req.url(), resourceType: type, ...extra },
      phase: this.ctx.phase(),
    });
    return true;
  }

  /**
   * Judged when the request leaves, so that the order in which answers arrive does not matter. What a page posts by itself
   * while it loads, such as telemetry, signs nobody in; after it, a step of a flow can: by a form, which is sent with a
   * method that writes, or elsewhere, and then the app's own requests carry a token. A request with a credential in its `authorization` header is never one of a
   * visitor the server does not know, in any phase: a server that refuses a credential is at fault.
   */
  private onSent(req: Request): void {
    const loading = this.ctx.phase() === 'load';
    const { origin } = new URL(req.url());
    const toApp = origin === this.ctx.origin || (this.ctx.apiOrigins ?? []).includes(origin);
    const headers = req.headers();
    if (!loading && toApp && CREDENTIAL_HEADERS.some((name) => holdsCredential(headers, name))) this.mayBeSignedIn = true;
    if (!holdsCredential(headers, 'authorization') && (loading || !this.mayBeSignedIn)) this.beforeSignIn.add(req);
    if (toApp && !SAFE_METHODS.has(req.method()) && !this.onlyLoads()) this.mayBeSignedIn = true;
  }

  /** Nobody acts on the page: the pass or the judge has loaded it, or a journey still opens its first page. */
  private onlyLoads(): boolean {
    const phase = this.ctx.phase();
    return phase === 'load' || phase === 'judge' || (this.opening && FIRST_STEP.test(phase));
  }

  /** Notes when the tab leaves for a new document. A form that is posted there may sign in, so it is no such load. */
  private noteOpening(page: Page, req: Request): void {
    if (req.resourceType() !== 'document' || !req.isNavigationRequest() || !SAFE_METHODS.has(req.method())) return;
    try {
      if (req.frame() === page.mainFrame()) this.opening = true;
    } catch {
      // the first request of a new tab has no frame yet: it is not this tab
    }
  }

  /** A response of status 400 or more: another origin counts only as a cross-origin or API-origin request, the own origin as a failed request. */
  private onResponse(res: Response): void {
    const status = res.status();
    if (status < 400) return;
    const req = res.request();
    if (isPrefetch(req)) return;
    if (new URL(req.url()).origin !== this.ctx.origin) {
      if (!this.addApiOrigin(req, `${status}`, `returned ${status}`, { status })) this.addCrossOrigin(req, `${status}`, { status });
      return;
    }
    const path = pathOf(req.url());
    const isFavicon = new URL(req.url()).pathname === '/favicon.ico';
    const type = req.resourceType();
    // the app asks who the visitor is, and there is nobody: with a sign-in or http access the same answer is a fault (D455)
    const unsigned = status === 401 && this.ctx.anonymous === true && this.beforeSignIn.has(req) && req.method() === 'GET' && (type === 'fetch' || type === 'xhr');
    this.add({
      target: `${req.method()} ${path} ${status}`,
      message: `${req.method()} ${path} returned ${status} (${type})${unsigned ? ANONYMOUS_NOTE : ''}`,
      severity: isFavicon ? 'low' : HIGH_TYPES.has(type) && !unsigned ? 'high' : 'medium',
      gating: !isFavicon && !unsigned,
      request: { method: req.method(), url: req.url(), status, resourceType: type },
      phase: this.ctx.phase(),
      ...(unsigned && WHO_IS_SIGNED_IN.test(new URL(req.url()).pathname) ? { asksWho: true } : {}),
    });
  }

  private noteDocument(page: Page, res: Response): void {
    const req = res.request();
    const status = res.status();
    if (req.resourceType() === 'document' && req.isNavigationRequest() && req.frame() === page.mainFrame() && (status < 300 || status > 399)) this.documentStatus = status;
  }

  /** A request that never got a response (an abort is not a failure). */
  private onRequestFailed(req: Request): void {
    if (isPrefetch(req)) return;
    const failure = req.failure()?.errorText ?? 'failed';
    if (failure.includes('ERR_ABORTED')) return;
    if (new URL(req.url()).origin !== this.ctx.origin) {
      if (!this.addApiOrigin(req, failure, `failed: ${failure}`, { failure })) this.addCrossOrigin(req, failure, { failure });
      return;
    }
    const path = pathOf(req.url());
    const type = req.resourceType();
    this.add({
      target: `${req.method()} ${path} ${failure}`,
      message: `${req.method()} ${path} failed: ${failure} (${type})`,
      severity: HIGH_TYPES.has(type) ? 'high' : 'medium',
      gating: true,
      request: { method: req.method(), url: req.url(), resourceType: type, failure },
      phase: this.ctx.phase(),
    });
  }

  /** A console error that says the browser blocked a request by CORS policy. */
  private onConsole(msg: ConsoleMessage): void {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!/blocked by CORS policy/.test(text)) return;
    const url = CORS_URL.exec(text)?.[1];
    // redact before the cut: a secret that crosses it would leave a prefix too short for its shape
    const path = url ? pathOf(url) : redactText(text).slice(0, 120);
    this.add({
      target: `cors:${path}`,
      message: `Request to ${url ?? 'another origin'} was blocked by CORS policy`,
      severity: 'high',
      gating: true,
      request: { method: 'GET', url: url ?? '' },
      phase: this.ctx.phase(),
      cors: true,
    });
  }

  async setup(page: Page): Promise<void> {
    // the context, not the page: a sign-in form may be sent into a new tab, whose first request leaves before its page
    // exists. Each pass has a context of its own, so this hears no other pass
    page.context().on('request', (req) => {
      this.noteOpening(page, req);
      this.onSent(req);
    });
    page.on('load', () => {
      this.opening = false;
    });
    page.on('response', (res) => {
      this.noteDocument(page, res);
      this.onResponse(res);
    });
    page.on('requestfailed', (req) => this.onRequestFailed(req));
    page.on('console', (msg) => this.onConsole(msg));
    page.on('pageerror', (error) => this.onPageError(error));
  }

  /** An app that breaks did not take "nobody is signed in" for an answer. Only what was heard before the error counts. */
  private onPageError(error: Error): void {
    if (this.thrownElsewhere(error)) return;
    for (const { texts } of this.seen.values()) {
      for (const seen of texts.values()) if (seen.asksWho) seen.threwAfter = true;
    }
  }

  /** Whether every script that the error's stack names is of another site; with none named, it may be the app's. */
  private thrownElsewhere(error: Error): boolean {
    const own = [this.ctx.origin, ...(this.ctx.apiOrigins ?? [])];
    const places = [...(error.stack ?? '').matchAll(/^\s+at .*?(https?:\/\/[^\s)]+):\d+:\d+/gm)].map((found) => found[1] as string);
    return places.length > 0 && places.every((place) => URL.canParse(place) && !isOwnSite(new URL(place).origin, own));
  }

  /** The browser holds another visitor now: nothing that was sent before can have signed this one in. */
  reset(): void {
    this.mayBeSignedIn = false;
  }

  /** A read that fails or hangs drops the images of other sites and nothing else: what the check heard is still reported. */
  async collect(page: Page): Promise<void> {
    await Promise.all([this.askAgain(), this.readImages(page), this.readRendered(page)]);
  }

  private heard(one: (s: Seen) => boolean | undefined): boolean {
    return [...this.seen.values()].some(({ texts }) => [...texts.values()].some(one));
  }

  /** Read only when a 401 or a script of another origin waits on the answer. A page that cannot be read keeps the finding. */
  private async readRendered(page: Page): Promise<void> {
    if (!this.heard((s) => s.asksWho || s.otherScript)) return;
    let timer: NodeJS.Timeout | undefined;
    const tooLate = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer from the page within ${PAGE_READ_MS / 1000} s`)), PAGE_READ_MS);
    });
    try {
      // the length of the text, and whether anything on show leads on: a page with neither is a bare error
      const shown = await Promise.race([
        page.evaluate(() => ({
          chars: document.body?.innerText.replace(/\s+/g, ' ').trim().length ?? 0,
          leads: Array.from(document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"]')).some((el) => el.checkVisibility()),
        })),
        tooLate,
      ]);
      this.rendered = shown.chars >= RENDERED_CHARS && shown.leads;
      this.blank = shown.chars < RENDERED_CHARS;
    } catch (e) {
      this.unreadPage = redactText((e as Error).message.split('\n')[0] ?? '').slice(0, MAX_REASON_CHARS);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readImages(page: Page): Promise<void> {
    if (this.images.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const tooLate = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer from the page within ${IMAGE_READ_MS / 1000} s`)), IMAGE_READ_MS);
    });
    try {
      for (const url of await Promise.race([evalInPage(page, brokenImages, null, [canComeIntoView]), tooLate])) {
        const seen = this.images.get(url);
        if (seen) this.add(seen);
      }
    } catch (e) {
      // the message of a failed read can hold text of the page
      this.unreadImages = redactText((e as Error).message.split('\n')[0] ?? '').slice(0, MAX_REASON_CHARS);
    } finally {
      clearTimeout(timer);
    }
  }

  warnings(): string[] {
    return [
      ...(this.unreadImages === undefined ? [] : [`failed-requests: images of other sites could not be read: ${this.unreadImages}`]),
      ...(this.unreadPage === undefined ? [] : [`failed-requests: the page could not be read, so ${this.heard((s) => s.asksWho) ? 'a 401 is reported' : 'a script of another site may stand low in the report'}: ${this.unreadPage}`]),
    ];
  }

  private findingOf(s: Seen): RawFinding {
    const match = s.cors
      ? undefined
      : this.patterns.find((p) =>
          matchesRequestPattern(p.parsed, {
            method: s.request.method,
            url: s.request.url,
            ...(s.request.status !== undefined ? { status: s.request.status } : {}),
          }),
        );
    const finding: RawFinding = {
      checkId: 'failed-requests',
      severity: s.severity,
      gating: s.gating && match === undefined,
      message: s.message,
      target: s.target,
      request: s.shownUrl === undefined ? s.request : { ...s.request, url: s.shownUrl },
      details: { phase: s.phase, ...(s.otherScript && this.blank ? { blankPage: true } : {}) },
    };
    if (match) finding.suppressedBy = match.suppression;
    return finding;
  }

  /** No finding: a page that renders normally asked who is signed in and was told that nobody is. A rule that allows it keeps it, suppressed. */
  private isSignedOutAnswer(seen: Seen, finding: RawFinding): boolean {
    return seen.asksWho === true && finding.suppressedBy === undefined && this.rendered && seen.threwAfter !== true && this.documentStatus < 400;
  }

  async evaluate(): Promise<RawFinding[]> {
    return [...this.seen.values()].flatMap(({ texts, more }) => {
      const findings = [...texts.values()].flatMap((s) => {
        const finding = this.findingOf(s);
        return this.isSignedOutAnswer(s, finding) ? [] : [finding];
      });
      return findings.length === 0 ? [] : [asOneFinding(findings, more)];
    });
  }
}

export const failedRequests: CheckPlugin = {
  id: 'failed-requests',
  listener: true,
  create: (ctx) => new FailedRequestsSession(ctx),
};
