import type { ConsoleMessage, Page, Response } from 'playwright';
import { matchesTextPattern, type Suppression } from '@smokejumper/spec';
import { MAX_FOLDED_TEXTS, normalizeMessage, redactAndCut, type CheckContext, type CheckPlugin, type CheckSession, type RawFinding } from '@smokejumper/core';
import { asOneFinding } from './folded';
import { isOwnSite } from './own-site';

/** The most characters of a console message that a finding shows. */
const MAX_MESSAGE_CHARS = 500;

const EXTENSION_SOURCE = /^(chrome|moz|safari-web)-extension:\/\//;

// Chromium's whole sentence when an answer forbids the frame. Other wording gates: a fault is not lowered on a guess (D454)
// It names the origin of the frame and never more, so the pattern takes nothing longer
const REFUSED_FRAME = /^Refused to display '(https?:\/\/[^/']+\/?)' in a frame because it set 'X-Frame-Options' to '[^']*'\.$/;
const PAGE_CONTENT_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;
/** A document that answered one of these refused this browser. */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([403, 429]);
/** The most places of one text that are told apart; a text logged from more of them counts as the app's own. */
const MAX_PROOFS_PER_TEXT = 10;
/** The answer of a redirect is no document of a frame: the one it leads to is. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The most addresses of frames, and origins of documents, that are kept. */
const MAX_FRAME_ADDRESSES = 200;
/** What `Function.prototype.toString` says of the browser's own `console.error`; a bound function or a proxy has no name. */
const NATIVE_CONSOLE_ERROR = /^function error\(\) \{\s*\[native code\]\s*\}$/;
/** A page that does not answer within this long is not waited for: what a third party logged on it is then kept. */
const CONSOLE_READ_MS = 2_000;

/**
 * Whose fault one occurrence may be. It is judged when the check evaluates, because the frame or the refusing answer may be
 * seen only after the message.
 */
type Proof =
  | { kind: 'own' }
  /** An exception whose top stack frame is a script of another origin. */
  | { kind: 'script'; origin: string }
  /**
   * A `console.error` located at an address of another origin: not the app's if a frame there holds that document. One that a
   * script of another site wrote (`foreign`) and that no frame holds is left out.
   */
  | { kind: 'frame'; url: string; origin: string; foreign: boolean }
  /** The browser refused a frame of another origin: not the app's if every document of it answered 403 or 429. */
  | { kind: 'refused'; origin: string };

const OWN: Proof = { kind: 'own' };

const keyOf = (proof: Proof): string => (proof.kind === 'own' ? 'own' : `${proof.kind} ${proof.kind === 'frame' ? proof.url : proof.origin}`);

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
  count: number;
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

/** The address of the script that threw (the top stack frame) and its origin, or undefined when the stack names none. */
function topFrame(stack: string | undefined): { url: string; origin: string } | undefined {
  for (const line of (stack ?? '').split('\n')) {
    const match = line.length > MAX_FRAME_LINE_CHARS ? null : STACK_FRAME_URL.exec(line);
    if (match) return webAddress(match[1]);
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

/**
 * Whether the page's `console.error` is still the browser's own. A script that wraps it, as error trackers do, is where the
 * browser then places every call, the app's too. No answer counts as wrapped.
 */
async function consoleIsNative(page: Page): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<null>((resolve) => void (timer = setTimeout(resolve, CONSOLE_READ_MS, null)));
    const source = await Promise.race([page.evaluate<string>('Function.prototype.toString.call(console.error)'), late]);
    return source !== null && NATIVE_CONSOLE_ERROR.test(source);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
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
  /** A script replaced `console.error`, so where a message stands does not say who wrote it: none is left out. */
  private consoleWrapped = false;
  private readingConsole: Promise<void> | undefined;
  constructor(private readonly ctx: CheckContext) {}

  /** The page's origin, or one the app named in `apiOrigins` (its own API or asset/CDN host, D157). */
  private isFirstParty(origin: string): boolean {
    return origin === this.ctx.origin || (this.ctx.apiOrigins ?? []).includes(origin);
  }

  // digits are folded out of a target, so one target can stand for several texts. Each is kept: a rule of the config must
  // cover all of them, and those a spec suppresses are kept apart from those it does not, which decide
  private record(kind: Seen['kind'], text: string, proof: Proof, location?: string): void {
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
      same.count++;
      // one occurrence from the app itself makes the finding the app's again
      if (same.proofs.size < MAX_PROOFS_PER_TEXT || same.proofs.has(keyOf(proof))) same.proofs.set(keyOf(proof), proof);
      else same.proofs.set(keyOf(OWN), OWN);
      return;
    }
    const entry: Text = { raw: text, suppressedBy, phase: this.ctx.phase(), proofs: new Map([[keyOf(proof), proof]]), count: 1 };
    if (location !== undefined) entry.location = location;
    if (seen.texts.size < MAX_FOLDED_TEXTS) seen.texts.set(shown, entry);
    else this.drop(seen, shown, entry, proof);
  }

  private drop(seen: Seen, shown: string, entry: Text, proof: Proof): void {
    seen.more = true;
    const key = keyOf(proof);
    if (seen.dropped.has(key)) return;
    if (seen.dropped.size < MAX_FOLDED_TEXTS) seen.dropped.set(key, [shown, entry]);
    else seen.unjudged = true;
  }

  /**
   * What a `console.error` says about whose it is: by the frame it was refused, else by where it was written. The browser's
   * own message stands at no line or column; a text that a script wrote stands at one, whatever the address of the script,
   * and then its words say nothing.
   */
  private proofOf(text: string, { url, lineNumber, columnNumber }: ReturnType<ConsoleMessage['location']>): Proof {
    const refused = lineNumber > 0 || columnNumber > 0 ? undefined : webAddress(REFUSED_FRAME.exec(text)?.[1]);
    if (refused && !this.isFirstParty(refused.origin)) return { kind: 'refused', origin: refused.origin };
    const at = webAddress(url);
    if (!at || this.isFirstParty(at.origin)) return OWN;
    return { kind: 'frame', ...at, foreign: (lineNumber > 0 || columnNumber > 0) && !this.isSameSite(at.origin) };
  }

  /** A host of the site's own domain, or of a named origin's: its code is not a third party's. */
  private isSameSite(origin: string): boolean {
    return isOwnSite(origin, [this.ctx.origin, ...(this.ctx.apiOrigins ?? [])]);
  }

  /** A third party's script wrote it, and no frame holds that script: not the owner's to fix. */
  private isLeftOut(proof: Proof): boolean {
    return proof.kind === 'frame' && proof.foreign && !this.consoleWrapped && !this.tooManyFramed && this.isAppsOwn(proof);
  }

  private isShown(text: Text): boolean {
    return [...text.proofs.values()].some((proof) => !this.isLeftOut(proof));
  }

  private isAppsOwn(proof: Proof): boolean {
    if (proof.kind === 'own') return true;
    if (proof.kind === 'script') return false;
    if (proof.kind === 'frame') return this.tooManyFramed || !this.framed.has(proof.url) || !this.pages.has(proof.url);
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
    return [...text.proofs.values()].some((proof) => !this.isLeftOut(proof) && this.isAppsOwn(proof));
  }

  /** The texts a finding shows: when none of them is the app's own, one that was left out and is takes the first place. */
  private textsOf(seen: Seen): Array<[string, Text]> {
    const all = [...seen.texts] as [[string, Text], ...Array<[string, Text]>];
    const kept = all.filter(([, text]) => this.isShown(text));
    if (kept.some(([, text]) => this.gates(text))) return kept;
    const [first = all[0], ...others] = kept;
    const left =[...seen.dropped.values()].find(([, text]) => this.gates(text));
    if (left) return [left, ...others];
    return seen.unjudged ? [[first[0], { ...first[1], proofs: new Map([[keyOf(OWN), OWN]]) }], ...others] : kept;
  }

  /** Why a text that is not the app's own does not gate, in words for the owner of the site. */
  private reasonOf(proof: Proof): string | undefined {
    if (proof.kind === 'frame') return `written by an embedded frame of ${proof.origin}, another site, not by this page`;
    if (proof.kind !== 'refused') return undefined;
    return `${proof.origin} answered ${this.refusalOf(proof.origin)} to this browser and may refuse automated browsers; open the page yourself to check`;
  }

  /** What one text is as a finding: `count` is that of all the texts it is folded with. */
  private findingOf({ kind, target, count }: Seen, shown: string, text: Text): RawFinding {
    const { suppressedBy, phase, location, proofs } = text;
    const own = this.gates(text);
    const script = [...proofs.values()].find((proof) => proof.kind === 'script');
    const why = own || suppressedBy ? undefined : [...proofs.values()].filter((proof) => !this.isLeftOut(proof)).map((proof) => this.reasonOf(proof)).find(Boolean);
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
      if (at) this.keepAddress(this.framed, at.url);
    });
    page.on('response', (res) => this.noteDocument(res));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const location = msg.location();
      if (isIgnoredConsoleError(text, location.url)) return;
      const proof = this.proofOf(text, location);
      // asked as the message arrives, while the document that wrote it is likely still there
      if (proof.kind === 'frame' && proof.foreign) this.readConsole(page);
      this.record('console.error', text, proof, location.url || undefined);
    });
    page.on('pageerror', (error) => {
      const text = error.message;
      if (text === 'Script error.' || text === 'Script error') return;
      if (error.stack && EXTENSION_SOURCE.test(/(?:chrome|moz|safari-web)-extension:\/\/\S+/.exec(error.stack)?.[0] ?? '')) return;
      if (/ResizeObserver loop/.test(text)) return;
      // a throw whose top frame is a third party's script is that script's bug: left out. One of another host of the
      // site is reported and never gates
      const thrower = topFrame(error.stack);
      if (thrower && !this.isSameSite(thrower.origin)) return;
      const proof: Proof = thrower && !this.isFirstParty(thrower.origin) ? { kind: 'script', origin: thrower.origin } : OWN;
      // the address of a script elsewhere is kept, so that a comparison knows that `apiOrigins` decides the finding
      this.record('exception', text, proof, thrower && thrower.origin !== this.ctx.origin ? thrower.url : undefined);
    });
  }

  private readConsole(page: Page): void {
    this.readingConsole ??= consoleIsNative(page).then((native) => {
      this.consoleWrapped ||= !native;
      this.readingConsole = undefined;
    });
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    await this.readingConsole;
    return [...this.seen.values()].flatMap((seen) => {
      const texts = this.textsOf(seen).filter(([, text]) => this.isShown(text));
      if (texts.length === 0) return [];
      // what was left out is not counted
      const count = [...seen.texts.values()].reduce((sum, text) => (this.isShown(text) ? sum : sum - text.count), seen.count);
      return [asOneFinding(texts.map(([shown, text]) => this.findingOf({ ...seen, count }, shown, text)), seen.more)];
    });
  }
}

export const consoleCheck: CheckPlugin = {
  id: 'console',
  listener: true,
  create: (ctx) => new ConsoleSession(ctx),
};
