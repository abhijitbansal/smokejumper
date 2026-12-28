import type { ConsoleMessage, Page, Response } from 'playwright';
import { matchesTextPattern, type Suppression } from '@smokejumper/spec';
import { MAX_FOLDED_TEXTS, normalizeMessage, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { asOneFinding } from './folded';
import { isOwnSite } from './own-site';

/** The most characters of a console message that a finding shows. */
const MAX_MESSAGE_CHARS = 500;
/** A document that does not say its address within this long is not waited for: what it wrote is kept. */
const DOCUMENT_READ_MS = 2_000;
/** How many messages of one page are asked about. A script can write without end; past this, one is kept and does not gate. */
const MAX_DOCUMENT_READS = 200;

const EXTENSION_SOURCE = /^(chrome|moz|safari-web)-extension:\/\//;

// Chromium's whole sentence when an answer forbids the frame. Other wording gates: a fault is not lowered on a guess (D454)
// It names the origin of the frame and never more, so the pattern takes nothing longer
const REFUSED_FRAME = /^Refused to display '(https?:\/\/[^/']+\/?)' in a frame because it set 'X-Frame-Options' to '[^']*'\.$/;
// Chromium's words, as an error, for a frame that a report-only policy names; what else such a policy names is logged as
// information. The browser went on, so nothing is broken (D530)
const REPORT_ONLY = /^Framing '[^']*' violates the following report-only Content Security Policy directive: "/;
// Chromium's words when it refuses the storage an embedded widget asks for: an automated browser, with no visitor who
// presses or allows anything, is refused where a visitor may not be
const STORAGE_REFUSED = /^requestStorageAccess(?:For)?: (?:Permission denied|Must be handling a user gesture to use)\.$/;
// and when a permissions policy refuses a camera, a payment sheet or the like
const POLICY_REFUSED = /^(?:\[Violation\] )?(?:Potential )?Permissions policy violation: /;
const PAGE_CONTENT_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;
/** A document that answered one of these refused this browser. */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([403, 429]);
/** The most places of one text that are told apart; a text logged from more of them counts as the app's own. */
const MAX_PROOFS_PER_TEXT = 10;
/** The answer of a redirect is no document of a frame: the one it leads to is. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The most addresses of frames, and origins of documents, that are kept. */
const MAX_FRAME_ADDRESSES = 200;

/**
 * Whose fault one occurrence may be. It is judged when the check evaluates, because the frame or the refusing answer may be
 * seen only after the message.
 */
type Proof =
  | { kind: 'own' }
  /** An exception whose top stack frame is a script of another origin. */
  | { kind: 'script'; origin: string }
  /** A `console.error` located at an address of another origin: not the app's if a frame there holds that document. */
  | { kind: 'frame'; url: string; origin: string }
  /** A `console.error` at an address of another site, past the messages that are asked: whose it is was not looked at. */
  | { kind: 'unasked'; origin: string }
  /**
   * A `console.error` at an address of another site that no document of the page can be tied to: `blank` when an embedded
   * `about:` document wrote it, else no document could be asked.
   */
  | { kind: 'untied'; url: string; origin: string; blank: boolean }
  /** The browser refused a frame of another origin: not the app's if every document of it answered 403 or 429. */
  | { kind: 'refused'; origin: string }
  /** The browser says what a report-only policy would have blocked. */
  | { kind: 'report-only' };

const OWN: Proof = { kind: 'own' };

/** Whether nothing that is seen later can make this proof the app's own: leaving one out at a limit loses nothing. */
const isNeverOwn = (proof: Proof): boolean => proof.kind === 'unasked' || proof.kind === 'report-only' || (proof.kind === 'untied' && proof.blank);

/** What tells two proofs of one text apart. Blank frames are one for each origin: their address changes nothing. */
function keyOf(proof: Proof): string {
  if (proof.kind === 'own' || proof.kind === 'report-only') return proof.kind;
  if (proof.kind === 'frame' || (proof.kind === 'untied' && !proof.blank)) return `${proof.kind} ${proof.url}`;
  return `${proof.kind} ${proof.origin}`;
}

/** How the documents of one origin answered. */
interface Answers {
  /** The lowest 403 or 429. */
  refusedWith?: number;
  /** One of them answered something else. */
  otherwise: boolean;
}

/** One distinct text, as it was first logged. */
interface Text {
  raw: string;
  /** The suppression that matches `raw`. */
  suppressedBy: Suppression | undefined;
  phase: string;
  location?: string;
  /** Every distinct proof of its occurrences, by `keyOf`: one that is the app's own makes the text the app's. */
  proofs: Map<string, Proof>;
}

/** The texts of one target that a spec suppresses, or those that none does. */
interface Seen {
  kind: 'console.error' | 'exception';
  target: string;
  /** By the text as the report shows it, so that texts a reader cannot tell apart are one; at most `MAX_FOLDED_TEXTS`. */
  texts: Map<string, Text>;
  /**
   * For each proof that came with a text past that list, the first such text, so that whether the finding gates does not
   * depend on which text came first. At most `MAX_FOLDED_TEXTS` of them.
   */
  dropped: Map<string, [shown: string, text: Text]>;
  /** A proof was left out of `dropped` as well: what it would have said is unknown, so the finding gates. */
  unjudged: boolean;
  count: number;
  /** More distinct texts than the list holds were logged. */
  more: boolean;
}

/** A frame line of a V8 stack: `at fn (url:line:col)` or `at url:line:col`. */
const STACK_FRAME_URL = /^\s*at\s+(?:.*?\()?((?:https?|file):\/\/[^\s)]+?)(?::\d+){1,2}\)?\s*$/;

// a page writes `error.stack`, and the pattern takes the square of a line's length: no real frame is this long
const MAX_FRAME_LINE_CHARS = 4_000;

/** The origin of the script that threw (the top stack frame), or undefined when the stack names none. */
function topFrameOrigin(stack: string | undefined): string | undefined {
  for (const line of (stack ?? '').split('\n')) {
    const match = line.length > MAX_FRAME_LINE_CHARS ? null : STACK_FRAME_URL.exec(line);
    if (!match) continue;
    try {
      const origin = new URL(match[1] as string).origin;
      return origin === 'null' ? undefined : origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** An http(s) address without its fragment, with its origin; undefined for any other (`about:srcdoc`, `chrome-error:`). */
function webAddress(url: string | undefined): { url: string; origin: string } | undefined {
  try {
    const parsed = new URL(url ?? '');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    parsed.hash = '';
    return { url: parsed.href, origin: parsed.origin };
  } catch {
    return undefined;
  }
}

/** What a document says of itself: its address, and whether it is the top one of its tab. */
interface Writer {
  url: string;
  top: boolean;
}

/**
 * The document a message was written in, as that document says it: its argument lives there. Undefined for a message with
 * no argument, or one whose document is gone or gives no answer.
 */
async function writtenIn(message: ConsoleMessage): Promise<Writer | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<undefined>((resolve) => void (timer = setTimeout(resolve, DOCUMENT_READ_MS, undefined)));
    // a worker has no `window`, and is no top document: its address says whose it is, as that of an embedded one does
    return await Promise.race([message.args()[0]?.evaluate(() => ({ url: location.href, top: typeof window !== 'undefined' && window === window.top })), late]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The proof of a message whose document was asked: one that cannot be tied to a document of the page says so. */
function answered(proof: Proof, writer: Writer | undefined, isNameless: (url: string) => boolean): Proof {
  if (proof.kind !== 'frame') return proof;
  if (writer === undefined) return { ...proof, kind: 'untied', blank: false };
  // an ad in a `srcdoc` or blank frame: its document has no address that says whose it is
  return !writer.top && isNameless(writer.url) ? { ...proof, kind: 'untied', blank: true } : proof;
}

export function isIgnoredConsoleError(text: string, locationUrl: string | undefined): boolean {
  if (text.startsWith('Failed to load resource')) return true;
  if (/blocked by CORS policy/.test(text)) return true;
  if (/ResizeObserver loop/.test(text)) return true;
  if (locationUrl !== undefined && EXTENSION_SOURCE.test(locationUrl)) return true;
  return false;
}

class ConsoleSession implements CheckSession {
  private readonly seen = new Map<string, Seen>();
  /** The documents that frames of the page held, as `webAddress` writes them. */
  private readonly framed = new Set<string>();
  /** The documents that answered as a page. A frame can also open a script's address, and that script's logs stay the page's. */
  private readonly pages = new Set<string>();
  private readonly answers = new Map<string, Answers>();
  // there were more than are kept: which of them came first must not decide, so none of them lowers a finding
  private tooManyFramed = false;
  private tooManyOrigins = false;
  /** A frame of another site, or one whose address says nothing of whose it is. */
  private heldFrameOfAnother = false;
  private documentReads = 0;
  /** The `console.error` messages so far, recorded in the order they were written: some wait for a document to answer. */
  private messages: Promise<void> = Promise.resolve();
  constructor(private readonly ctx: CheckContext) {}

  /** The page's origin, or one the app named in `apiOrigins` (its own API or asset/CDN host, D157). */
  private isFirstParty(origin: string): boolean {
    return origin === this.ctx.origin || (this.ctx.apiOrigins ?? []).includes(origin);
  }

  /** A host of the site's own domain, or of a named origin's: what its frames write is not a third party's. */
  private isSameSite(origin: string): boolean {
    return isOwnSite(origin, [this.ctx.origin, ...(this.ctx.apiOrigins ?? [])]);
  }

  /**
   * Whether an embedded document's address says nothing of this site: none yet, `about:`, `data:`, or a `blob:` of an
   * opaque or other origin. The browser's own error page for a frame that failed is not one of these.
   */
  private isNameless(url: string): boolean {
    if (url === '' || url.startsWith('about:') || url.startsWith('data:')) return true;
    if (!url.startsWith('blob:') || !URL.canParse(url)) return false;
    const { origin } = new URL(url);
    return origin === 'null' || !this.isSameSite(origin);
  }

  /**
   * A permission the browser refused to an embedded third party. Its own message has no argument, where a `console.error`
   * of a script has what it was given, so the same words written by the app stay. A refusal by policy counts only at an
   * address of another site: at one of your own it says that the app refuses what it asks for itself.
   */
  private isRefusedPermission(message: ConsoleMessage, text: string, url: string): boolean {
    const at = webAddress(url);
    const refused = STORAGE_REFUSED.test(text) || (POLICY_REFUSED.test(text) && at !== undefined && !this.isSameSite(at.origin));
    return refused && message.args().length === 0;
  }

  /**
   * Records a `console.error`, unless a frame of another site wrote it: the owner cannot change what that logs. Only a
   * message that stands at an address of another site is asked about, at once, while its document is there.
   */
  private consoleError(message: ConsoleMessage, text: string, location: ReturnType<ConsoleMessage['location']>): void {
    const at = webAddress(location.url);
    const elsewhere = at && !this.isSameSite(at.origin) ? at.origin : undefined;
    const past = elsewhere !== undefined && ++this.documentReads > MAX_DOCUMENT_READS;
    const asked = elsewhere !== undefined && !past ? writtenIn(message) : undefined;
    const proof: Proof = past ? { kind: 'unasked', origin: elsewhere } : this.proofOf(text, location);
    const phase = this.ctx.phase();
    this.messages = this.messages.then(async () => {
      const writer = await asked;
      const document = webAddress(writer?.url);
      if (document && !this.isSameSite(document.origin)) return;
      this.record('console.error', text, asked ? answered(proof, writer, (url) => this.isNameless(url)) : proof, location.url || undefined, phase);
    });
  }

  // digits are folded out of a target, so one target can stand for several texts. Each is kept: a rule of the config must
  // cover all of them, and those a spec suppresses are kept apart from those it does not, which decide
  private record(kind: Seen['kind'], text: string, proof: Proof, location?: string, phase = this.ctx.phase()): void {
    const target = `${kind}:${normalizeMessage(text)}`;
    const shown = redactAndCut(text, MAX_MESSAGE_CHARS);
    const known = [this.seen.get(`open ${target}`), this.seen.get(`suppressed ${target}`)].map((s) => s?.texts.get(shown)).find((t) => t?.raw === text);
    const suppressedBy = known ? known.suppressedBy : this.ctx.suppressions.find((s) => matchesTextPattern(s.pattern, text));
    const key = `${suppressedBy ? 'suppressed' : 'open'} ${target}`;
    const seen: Seen = this.seen.get(key) ?? { kind, target, texts: new Map(), dropped: new Map(), unjudged: false, count: 0, more: false };
    this.seen.set(key, seen);
    seen.count++;
    const same = seen.texts.get(shown);
    if (same) {
      // one occurrence from the app itself makes the finding the app's again
      if (same.proofs.size < MAX_PROOFS_PER_TEXT || same.proofs.has(keyOf(proof))) same.proofs.set(keyOf(proof), proof);
      else if (!isNeverOwn(proof)) same.proofs.set(keyOf(OWN), OWN);
      return;
    }
    const entry: Text = { raw: text, suppressedBy, phase, proofs: new Map([[keyOf(proof), proof]]) };
    if (location !== undefined) entry.location = location;
    if (seen.texts.size < MAX_FOLDED_TEXTS) seen.texts.set(shown, entry);
    else this.drop(seen, shown, entry, proof);
  }

  private drop(seen: Seen, shown: string, entry: Text, proof: Proof): void {
    seen.more = true;
    const key = keyOf(proof);
    if (seen.dropped.has(key)) return;
    if (seen.dropped.size < MAX_FOLDED_TEXTS) seen.dropped.set(key, [shown, entry]);
    else if (!isNeverOwn(proof)) seen.unjudged = true;
  }

  /**
   * What a `console.error` says about whose it is: by the frame it was refused, else by where it was written. The browser's
   * own message stands at no line or column; a text that a script wrote stands at one, whatever the address of the script,
   * and then its words say nothing.
   */
  private proofOf(text: string, { url, lineNumber, columnNumber }: ReturnType<ConsoleMessage['location']>): Proof {
    const isBrowsers = lineNumber === 0 && columnNumber === 0;
    if (isBrowsers && REPORT_ONLY.test(text)) return { kind: 'report-only' };
    const refused = isBrowsers ? webAddress(REFUSED_FRAME.exec(text)?.[1]) : undefined;
    if (refused && !this.isFirstParty(refused.origin)) return { kind: 'refused', origin: refused.origin };
    const at = webAddress(url);
    return at && !this.isFirstParty(at.origin) ? { kind: 'frame', ...at } : OWN;
  }

  /** Whether a frame held this address and it answered as a page; false once there were more than are kept. */
  private isFrameDocument(url: string): boolean {
    return !this.tooManyFramed && this.framed.has(url) && this.pages.has(url);
  }

  private isAppsOwn(proof: Proof): boolean {
    if (proof.kind === 'own') return true;
    if (proof.kind === 'script' || proof.kind === 'unasked' || proof.kind === 'report-only') return false;
    if (proof.kind === 'frame') return !this.isFrameDocument(proof.url);
    // with no frame on the page that may be another party's, what no document can be asked about can only be the page's own
    if (proof.kind === 'untied') return !proof.blank && (this.tooManyFramed || !this.heldFrameOfAnother);
    return this.refusalOf(proof.origin) === undefined;
  }

  /**
   * The status an origin refused with, when every document of it that answered refused. The message does not say which
   * frame it is about, so one document that answered anything else leaves it open, and then nothing is lowered.
   */
  private refusalOf(origin: string): number | undefined {
    const answers = this.answers.get(origin);
    return this.tooManyOrigins || answers === undefined || answers.otherwise ? undefined : answers.refusedWith;
  }

  /** Keeps the address of a frame or of a page; past the limit, no frame lowers a finding. */
  private keepAddress(set: Set<string>, url: string): void {
    if (set.has(url)) return;
    if (set.size < MAX_FRAME_ADDRESSES) set.add(url);
    else this.tooManyFramed = true;
  }

  private noteAnswer(origin: string, status: number): void {
    if (REDIRECT_STATUSES.has(status)) return;
    const answers = this.answers.get(origin) ?? { otherwise: false };
    if (!this.answers.has(origin)) {
      if (this.answers.size >= MAX_FRAME_ADDRESSES) this.tooManyOrigins = true;
      else this.answers.set(origin, answers);
    }
    if (REFUSED_STATUSES.has(status)) answers.refusedWith = Math.min(status, answers.refusedWith ?? status);
    else answers.otherwise = true;
  }

  /** A document that answered: as a page, and whether it refused this browser. */
  private noteDocument(res: Response): void {
    if (res.request().resourceType() !== 'document') return;
    const at = webAddress(res.url());
    if (!at) return;
    if (PAGE_CONTENT_TYPE.test(res.headers()['content-type'] ?? '')) this.keepAddress(this.pages, at.url);
    this.noteAnswer(at.origin, res.status());
  }

  private gates(text: Text): boolean {
    return [...text.proofs.values()].some((proof) => this.isAppsOwn(proof));
  }

  /** The texts a finding shows: when none of them is the app's own, one that was left out and is takes the first place. */
  private textsOf(seen: Seen): Array<[string, Text]> {
    const kept = [...seen.texts];
    if (kept.some(([, text]) => this.gates(text))) return kept;
    const [first, ...others] = kept as [[string, Text], ...Array<[string, Text]>];
    const left = [...seen.dropped.values()].find(([, text]) => this.gates(text));
    if (left) return [left, ...others];
    return seen.unjudged ? [[first[0], { ...first[1], proofs: new Map([[keyOf(OWN), OWN]]) }], ...others] : kept;
  }

  /** Why a text that is not the app's own does not gate, in words for the owner of the site. */
  private reasonOf(proof: Proof): string | undefined {
    if (proof.kind === 'frame' || (proof.kind === 'untied' && this.isFrameDocument(proof.url))) {
      return `written by an embedded frame of ${proof.origin}, another site, not by this page`;
    }
    if (proof.kind === 'untied') {
      const who = proof.blank
        ? 'by an embedded document with no address of its own, as a srcdoc or blank frame'
        : 'on a page with a frame of another site or a blank one; which document wrote it could not be told';
      return `written at an address of ${proof.origin}, another site, ${who}`;
    }
    if (proof.kind === 'unasked') return `written at an address of ${proof.origin}, another site; only the first ${MAX_DOCUMENT_READS} such messages of a page are asked which frame wrote them`;
    if (proof.kind === 'report-only') return 'a report-only policy blocks nothing; it says what an enforced one would block';
    if (proof.kind !== 'refused') return undefined;
    return `${proof.origin} answered ${this.refusalOf(proof.origin)} to this browser and may refuse automated browsers; open the page yourself to check`;
  }

  /** What one text is as a finding: `count` is that of all the texts it is folded with. */
  private findingOf({ kind, target, count }: Seen, shown: string, text: Text): RawFinding {
    const { suppressedBy, phase, location, proofs } = text;
    const own = this.gates(text);
    const script = [...proofs.values()].find((proof) => proof.kind === 'script');
    const why = own || suppressedBy ? undefined : [...proofs.values()].map((proof) => this.reasonOf(proof)).find(Boolean);
    const finding: RawFinding = {
      checkId: 'console',
      severity: kind === 'exception' && own ? 'high' : 'medium',
      gating: suppressedBy === undefined && own,
      message: `${kind === 'exception' ? 'Uncaught exception' : 'console.error'}: ${shown}${why ? ` (not gating: ${why})` : ''}`,
      target,
      details: { count, phase, ...(location ? { location } : {}), ...(!own && script ? { scriptOrigin: script.origin } : {}) },
    };
    if (suppressedBy) finding.suppressedBy = suppressedBy;
    return finding;
  }

  async setup(page: Page): Promise<void> {
    page.on('framenavigated', (frame) => {
      const at = frame === page.mainFrame() ? undefined : webAddress(frame.url());
      if (!at) return;
      this.keepAddress(this.framed, at.url);
      if (!this.isSameSite(at.origin)) this.heldFrameOfAnother = true;
    });
    // an ad tag writes into a blank frame and takes it out again; a blank frame may fire no other event
    page.on('framedetached', (frame) => this.noteNameless(frame.url()));
    page.on('response', (res) => this.noteDocument(res));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const location = msg.location();
      if (isIgnoredConsoleError(text, location.url) || this.isRefusedPermission(msg, text, location.url)) return;
      this.consoleError(msg, text, location);
    });
    page.on('pageerror', (error) => {
      const text = error.message;
      if (text === 'Script error.' || text === 'Script error') return;
      if (error.stack && EXTENSION_SOURCE.test(/(?:chrome|moz|safari-web)-extension:\/\/\S+/.exec(error.stack)?.[0] ?? '')) return;
      if (/ResizeObserver loop/.test(text)) return;
      // a throw whose top frame is another origin's script is that script's bug, not the app's: reported, never gating
      const origin = topFrameOrigin(error.stack);
      this.record('exception', text, origin !== undefined && !this.isFirstParty(origin) ? { kind: 'script', origin } : OWN);
    });
  }

  async collect(page: Page): Promise<void> {
    for (const frame of page.frames()) if (frame !== page.mainFrame()) this.noteNameless(frame.url());
  }

  private noteNameless(url: string): void {
    if (this.isNameless(url)) this.heldFrameOfAnother = true;
  }

  async evaluate(): Promise<RawFinding[]> {
    await this.messages;
    return [...this.seen.values()].map((seen) => asOneFinding(this.textsOf(seen).map(([shown, text]) => this.findingOf(seen, shown, text)), seen.more));
  }
}

export const consoleCheck: CheckPlugin = {
  id: 'console',
  listener: true,
  create: (ctx) => new ConsoleSession(ctx),
};
