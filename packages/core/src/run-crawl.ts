import { hasListedQuery, resolveSpecUrl, redirectTargetFor, DEFAULT_LOGIN_PATHS, type Spec } from '@smokejumper/spec';
import { passKey, screenPasses } from './color-scheme';
import { admitPage, isFurtherPage, isLanguageVariant, isPlainOfTaken, newPageBudget, type PageBudget } from './crawl-budget';
import { maskedRoute, refuseStoppedHop, warnOnce } from './crawl-refusals';
import { judgeLinkTrail, newLinkTrail, noteAsked, noteNamed, noteSent, type LinkTrail } from './crawl-trail';
import { destructiveRoute, isDestructivePath, maskPath } from './destructive-paths';
import { InfraError } from './errors';
import { hasHttpAccess } from './http-access';
import { addressPaths, documentUrl, hashPathOf, hashQueryListed, keepHashPage, pageUrl, placeOf, routeOfUrl } from './hash-page';
import { isWithheldPage, lacksSignIn, noPageWithoutSignIn, specForRoute } from './withheld';
import { classifyLanding, isLoginPath, isSameSiteMove, isSignInAddress } from './landing';
import { redirectIntoLeftOut } from './left-out';
import { pageLimitSentence } from './page-limit';
import { languageOf, languageSentence } from './page-variants';
import { lowerRefusedLinks, noteNotLoaded, refusalSentence, stoppedByRefusals } from './refusal';
import { wasRefused } from './run-counts';
import { readRobots, ROBOTS_MAX_BYTES } from './robots';
import { markDroppedStartLinks, runJob, type Job } from './run-jobs';
import { pool, PoolFailure } from './run-pool';
import { authFor } from './run-probes';
import { settleLinks, settleUnreached, type PassLinks } from './run-unreached';
import { emit } from './run-progress';
import { excludeListsOf, httpFor, isExcludedPath, isLeftOut, keyFor, leftOutByQuery, leftOutByRobots, recordLeftOutByRedirect, type RunSession } from './run-session';
import type { LinkStatus, LinkStatusCache, RunPlan } from './types';

/** How many times a crawl start URL may change origin (scheme or `www.`) before the crawl refuses it (D179). */
const MAX_ORIGIN_MOVES = 3;

/** One crawl: the session it belongs to, where it is, and the pages it has admitted. */
interface Crawler {
  s: RunSession;
  crawl: NonNullable<RunPlan['crawl']>;
  /** The crawl origin; it moves when the start URL leads to another origin of the same site. */
  origin: string;
  /** The pages it has admitted, within the page limit. */
  budget: PageBudget;
  /** Where the links led; judged at the end of a signed-in crawl. */
  trail: LinkTrail;
}

/** The link being admitted, with what is known of it before it is probed. */
interface Admission {
  url: string;
  isStart: boolean;
  foundOnGuardedPage: boolean;
  spec: Spec | undefined;
  links: LinkStatusCache;
}

/** What the probes of the start URL went through: the answer, where it came from, and the origin moves and the downgrade on the way. */
interface MoveState {
  res: LinkStatus;
  probedFrom: string;
  moves: number;
  downgraded: boolean;
  movedOrigin: boolean;
  /** the origin that was trusted in the loop and probed again with access: if that probe moves on, it was a hop */
  reprobed: string | null;
}

/**
 * What a re-probe of `admitted` found, when it did not end on `admitted` itself: it could not finish, left the origin,
 * or landed on another URL (the login page, another path, a different query). Null when it ended on the landing. Origins
 * and paths only, the paths masked: the server chose them, and an identity provider's address carries state (F13, D178).
 */
function reprobeBounce(s: RunSession, again: LinkStatus, admitted: string): string | null {
  if (again.status === null) {
    const masked = `${new URL(admitted).origin}${maskPath(new URL(admitted).pathname)}`;
    return `cannot be followed to its end (${(again.error ?? 'network error').split(documentUrl(admitted)).join(masked)})`;
  }
  const to = keepHashPage(again.finalUrl ?? admitted, admitted);
  if (again.leftOrigin !== true && to === admitted) return null;
  const problem = classifyLanding(admitted, to, { loginPaths: s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: true });
  if (again.leftOrigin === true || problem === 'redirected-offsite') return `redirects to another origin (${new URL(to).origin})`;
  const where = maskedRoute(to);
  return problem === 'redirected-to-login' ? `redirects to the login page (${where})` : `redirects to ${where}`;
}

/**
 * A link that names an origin the crawl moved away from is the same page on the current origin; any other
 * origin is dropped here and never probed (R6). Null when it is dropped.
 */
function onCrawlOrigin(c: Crawler, link: string): string | null {
  const linkURL = new URL(link);
  const url = linkURL.origin !== c.origin && c.s.movedFrom.has(linkURL.origin) ? pageUrl(linkURL.pathname + linkURL.search + linkURL.hash, c.origin) : link;
  if (new URL(url).origin !== c.origin) {
    warnOnce(c.s, `link to another origin ${url} not probed or visited`);
    return null;
  }
  return url;
}

/**
 * Whether an address is refused before any probe: a logout or delete path of a link that carries credentials (`guarded`),
 * or an excluded path, the path behind a hash included. A start URL on either has nothing to crawl (an `InfraError`).
 */
function refusedByPath(c: Crawler, a: Admission, guarded: boolean): boolean {
  const { s } = c;
  const paths = addressPaths(new URL(a.url));
  const masked = maskedRoute(a.url);
  const destructive = guarded && destructiveRoute(new URL(a.url)) !== undefined;
  if (destructive && !a.isStart) {
    s.skippedByAdmission.add(masked);
    return true;
  }
  if (paths.some((path) => isExcludedPath(s, path))) {
    if (a.isStart) {
      // a crawl that starts on an excluded path would visit nothing and read as a pass
      throw new InfraError(`cannot crawl ${a.url}: the start path ${masked} is excluded (${excludeListsOf(s)}), so no page would be visited`);
    }
    s.excludedByAdmission.add(masked);
    return true;
  }
  if (destructive) {
    throw new InfraError(`cannot crawl ${a.url}: the start path ${masked} is a logout or delete path, which a signed-in run never requests`);
  }
  return false;
}

/** The origin of a start URL's probe is the crawl origin: trust it and probe again with access, or stop. True to probe again. */
async function reprobeWithAccess(c: Crawler, a: Admission, m: MoveState): Promise<boolean> {
  const { s } = c;
  if (m.downgraded || s.trustedOrigins.has(c.origin)) return false;
  // trusted even when `http` holds no header: the page pass takes the TLS opt-out from the same options
  s.trustedOrigins.add(c.origin);
  if (!s.hasAccess) return false;
  m.reprobed = c.origin;
  m.res = await a.links.check(documentUrl(m.probedFrom));
  return true;
}

/** The start URL's probe left the crawl origin for `to`: move the crawl there (same site only) and probe from it. */
async function moveOrigin(c: Crawler, a: Admission, m: MoveState, to: string): Promise<void> {
  const { s } = c;
  // a hop that moves on only for an authorized request was trusted for that one re-probe (D198); it is not the
  // last origin, so it stops being trusted and no later probe or page of it carries the header (D228)
  if (m.reprobed === c.origin) {
    s.trustedOrigins.delete(c.origin);
    m.reprobed = null;
  }
  if (!isSameSiteMove(m.probedFrom, to)) {
    if (lacksSignIn(s.plan, a.url)) throw new InfraError(noPageWithoutSignIn(a.url, `${new URL(to).origin}${maskPath(new URL(to).pathname)}`));
    throw new InfraError(`cannot crawl ${a.url}: it redirects to ${to}, another site; start the crawl at ${to} to crawl that site`);
  }
  if (m.moves === MAX_ORIGIN_MOVES) {
    throw new InfraError(`cannot crawl ${a.url}: it changes origin more than ${MAX_ORIGIN_MOVES} times (the last redirect goes to ${to}); start the crawl at that URL`);
  }
  m.moves++;
  // sticky while the chain stays on http: https to http://www. to http://apex is one downgrade, not two moves
  m.downgraded = new URL(to).protocol === 'http:' && (m.downgraded || new URL(m.probedFrom).protocol === 'https:');
  // a saved sign-in is never sent to an origin the user did not type, and over plain http every cookie without
  // `Secure` would be in clear text: stop before the probe of the hop (D323; D198 does the same for http.headers)
  if (m.downgraded && (a.spec?.frontmatter.auth ?? c.crawl.auth) !== undefined) {
    throw new InfraError(
      `cannot crawl ${a.url}: it redirects to ${new URL(to).origin}, over plain http, and a saved sign-in is not sent after a downgrade from https to http; check the address, or start the crawl at the https address`,
    );
  }
  s.movedFrom.add(c.origin);
  c.origin = new URL(to).origin;
  m.movedOrigin = true;
  s.warnings.push(`crawl origin moved to ${c.origin}`);
  m.probedFrom = to;
  m.res = await a.links.check(documentUrl(to));
}

/** One step of the start URL's origin chain. True when the answer ended on another origin or was probed again, so the loop goes on. */
async function nextHop(c: Crawler, a: Admission, m: MoveState): Promise<boolean> {
  const to = keepHashPage(m.res.finalUrl ?? m.probedFrom, m.probedFrom);
  if (new URL(to).origin === c.origin) return reprobeWithAccess(c, a, m);
  await moveOrigin(c, a, m, to);
  return true;
}

/**
 * A start URL that the probe saw leave its origin: another scheme or a `www.` change of the same site moves the
 * crawl origin there and probes again from it, until the landing origin is stable (at most MAX_ORIGIN_MOVES
 * moves, each a same-site move): `http://a.com` to `https://a.com` to `https://www.a.com` is one chain (D145,
 * D179). Anywhere else is an error, not an empty crawl.
 * `http.headers` and `http.credentials` go to the origin the user typed and to the one the start URL finally
 * lands on, never to a hop it passes through and never to an origin reached by a downgrade from https to http
 * (D198). So a moved-to origin is probed without them first: a further move shows it was a hop, and no further
 * move shows it is the last origin, which is then trusted and probed again with them.
 */
async function probeAdmission(c: Crawler, a: Admission): Promise<MoveState> {
  // the probe asks the document: a server is never sent the hash
  const m: MoveState = { res: await a.links.check(documentUrl(a.url)), probedFrom: a.url, moves: 0, downgraded: false, movedOrigin: false, reprobed: null };
  while (a.isStart && (await nextHop(c, a, m))) {
    // each pass probes the next origin of the chain
  }
  if (m.downgraded) {
    c.s.warnings.push(
      // an origin the user typed stays trusted even when a chain comes back to it over http
      `crawl origin ${c.origin} was reached by a downgrade from https to http${hasHttpAccess(c.s.plan.http) && !c.s.trustedOrigins.has(c.origin) ? '; http.headers and http.credentials are not sent to it' : ''}`,
    );
  }
  return m;
}

/**
 * Whether a crawl that carries a sign-in (`crawl.auth`) was sent from `requested` to the login page: the session is lost or
 * never worked. A link to a sign-in page itself (`/login`, or `/signin` that leads there) is no such problem.
 */
function sentToSignIn(c: Crawler, requested: string, landed: string): boolean {
  if (c.crawl.auth === undefined) return false;
  const loginPaths = c.s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS;
  return classifyLanding(requested, landed, { loginPaths }) === 'redirected-to-login' && !addressPaths(new URL(requested)).some((path) => isLoginPath(path, loginPaths));
}

/** What an OAuth or a SAML sign-in request carries in its query, whatever its path is. */
const SIGN_IN_PARAMS = ['client_id', 'SAMLRequest'];

/**
 * Whether an address of another origin is a sign-in: one that would be on the site's own origin, an authorisation
 * endpoint, or a sign-in request by its query.
 */
function isSignInElsewhere(c: Crawler, landed: URL): boolean {
  const loginPaths = [...(c.s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS), '**/authorize'];
  return isSignInAddress(landed.href, loginPaths) || SIGN_IN_PARAMS.some((name) => landed.searchParams.has(name));
}

/**
 * Something of the app was found and is not read: a rule of the run that every page has to clear cannot be cleared (D481).
 */
function cannotTell(c: Crawler): void {
  c.s.pageFacts.push({ facts: [] });
}

/** A page of the app that the crawl knows of and does not read. */
function unreadPage(c: Crawler): null {
  cannotTell(c);
  return null;
}

/**
 * A link that the crawl does not read. When one of its `addresses`, its own or the one it was redirected to, is a
 * sign-in, the run knows of one and has not seen what stands there.
 */
function leaveUnread(c: Crawler, ...addresses: string[]): null {
  const loginPaths = c.s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS;
  if (addresses.some((address) => isSignInAddress(address, loginPaths))) cannotTell(c);
  return null;
}

/** What a probe answers when the site has nothing at an address: no page is left unread there. */
const NOTHING_THERE: ReadonlySet<number | null> = new Set([404, 410]);

const isHtml = (res: LinkStatus): boolean => (res.contentType ?? '').toLowerCase().includes('html');

/** A probe that was answered with a file: it is no page where a visitor signs in, whatever its path says. */
const isFile = (res: LinkStatus): boolean => res.status !== null && res.status >= 200 && res.status < 300 && res.contentType !== undefined && !isHtml(res);

/**
 * A link that refuses the sign-in it was asked with, its spec's or the crawl's, is loaded all the same, so that its page
 * pass gates it: a redirect to the login page (a spec's is judged by `classifyAdmission`), or a 401 or 403 to the
 * signed-in probe. A start URL that answers 401 or 403 stays an error.
 */
function refusesSignIn(c: Crawler, a: Admission, res: LinkStatus): boolean {
  if ((a.spec?.frontmatter.auth ?? c.crawl.auth) === undefined) return false;
  if (!a.isStart && (res.status === 401 || res.status === 403)) return true;
  return sentToSignIn(c, a.url, keepHashPage(res.finalUrl ?? a.url, a.url));
}

/** What a start URL that has no page answered. For a 429, what it means and what to do; its content type says nothing. */
function startAnswer(res: LinkStatus, html: boolean): string {
  if (res.status === null) return res.error ?? 'network error';
  if (res.status === 429) return 'status 429; the site limits requests: wait, then run it again with "concurrency: 1" in smokejumper.config.yaml';
  return `status ${res.status}${html ? '' : ' (not HTML)'}`;
}

/**
 * True when the probe has no page to admit: a start URL then has nothing to crawl (an `InfraError`), a link is not visited.
 * A probe that stopped at an off-origin redirect has no body to judge; the landing checks decide.
 */
function probeUnusable(c: Crawler, a: Admission, res: LinkStatus): boolean {
  // a site that asked for fewer requests gets none that can be left out (D570)
  if (res.status === 429) c.s.rateLimited = true;
  if (refusesSignIn(c, a, res)) return false;
  const html = isHtml(res);
  if (!(res.status === null || res.status >= 400 || (!html && res.leftOrigin !== true))) return false;
  if (a.isStart) throw new InfraError(`cannot crawl ${a.url}: ${startAnswer(res, html)}`);
  // a 404 or a file says nothing of the app; a refusal or a server error hides a page of it
  if (res.status === 401 || res.status === 403 || (res.status ?? 0) >= 500) cannotTell(c);
  return true;
}

/** Where the probe landed, and whether the page is kept as requested (a problem to report) or crawled where it landed. */
interface Landing {
  problem: ReturnType<typeof classifyLanding>;
  keepRequested: boolean;
  admitted: string;
}

/**
 * The probe followed a redirect. For a page the spec asked for that is a problem to report, so the page is
 * kept as requested and the page pass finds the same redirect and gates (D141). Any other link is crawled
 * where it landed, or skipped when that is another origin (null).
 */
function classifyAdmission(c: Crawler, a: Admission, m: MoveState): Landing | null {
  const final = keepHashPage(m.res.finalUrl ?? m.probedFrom, m.probedFrom);
  // After a move the page is judged as the requested path on the new origin, so a start that lands on the login
  // page still gates there instead of becoming the crawl's first page.
  const asked = new URL(a.url);
  const requested = m.movedOrigin ? pageUrl(asked.pathname + asked.search + asked.hash, c.origin) : a.url;
  // A spec with `auth` signs in, so a landing on another path of its origin is a problem too, as in the page pass
  // (D181): the probe carries the same saved login, and a sign-in `loginPaths` does not know must not be crawled.
  const problem = classifyLanding(requested, final, {
    loginPaths: c.s.plan.loginPaths ?? DEFAULT_LOGIN_PATHS,
    signedIn: a.spec?.frontmatter.auth !== undefined,
  });
  // A start URL sent to the login page is kept whether or not a spec covers it: crawling the login page as the
  // first page would read PASS for an app the crawl never got into (D173). So is any link of a signed-in crawl.
  // So is a page whose spec expects a redirect (D571): its page pass is what holds the landing against the spec.
  const expects = redirectTargetFor(a.spec?.frontmatter.redirectsTo, a.spec?.frontmatter.auth ?? c.crawl.auth) !== undefined;
  // what only lacks the sign-in that GitHub withheld is no problem of the app
  const isWithheld = problem === 'redirected-to-login' && lacksSignIn(c.s.plan, requested);
  const keepRequested =
    expects ||
    ((problem === 'redirected-offsite' || problem === 'redirected-elsewhere') && a.spec !== undefined) ||
    (problem === 'redirected-to-login' && !isWithheld && (a.spec !== undefined || a.isStart || sentToSignIn(c, requested, final)));
  if (problem === 'redirected-offsite') noteSent(c.trail, a.url, final, c.origin);
  if (problem === 'redirected-offsite' && !keepRequested) {
    // the landing URL as origin and masked path only: an identity provider's carries state, nonce and client_id (D178)
    c.s.warnings.push(`cross-origin redirect from ${new URL(a.url).origin}${maskedRoute(a.url)} to ${new URL(final).origin}${maskPath(new URL(final).pathname)}; not visited`);
    if (isSignInElsewhere(c, new URL(final))) cannotTell(c);
    return null;
  }
  // a sign-in page that is crawled is crawled once, not once for each hash that was carried to it
  const carried = problem === 'redirected-to-login' && hashPathOf(new URL(final)) === hashPathOf(new URL(requested));
  return { problem, keepRequested, admitted: keepRequested ? pageUrl(requested) : carried ? documentUrl(final) : final };
}

/**
 * A probe that stopped before a page that `exclude` names too may have found a lost sign-in, which is asked before the
 * globs: the login page, or for a spec with `auth` another path (D181). The page is then kept as requested. Null when the
 * stop is what it says: a logout or delete path, an excluded page, or a page that needs no sign-in.
 */
function lostSignIn(c: Crawler, a: Admission, m: MoveState): Landing | null {
  const stopped = new URL(m.res.finalUrl ?? a.url);
  // a stop before a logout path, or before a hash whose query acts, is never a lost sign-in: the page stays unloaded
  if (destructiveRoute(stopped) !== undefined || hashQueryListed(stopped, c.s.plan.excludeQuery ?? [])) return null;
  if ((a.spec?.frontmatter.auth ?? c.crawl.auth) === undefined) return null;
  const landing = classifyAdmission(c, a, m);
  return landing?.keepRequested === true && landing.problem !== 'redirected-offsite' ? landing : null;
}

/** Where the probe says to take the link: its landing, or null when it is not visited. */
function landingOfProbe(c: Crawler, a: Admission, m: MoveState): Landing | null {
  // A probe that stopped before a hop into a logout or delete path (`/bye` to `/logout`) has no body to judge, and
  // nothing was requested at that hop: a link is not visited, a start URL has nothing to crawl.
  if (m.res.skipped) return lostSignIn(c, a, m) ?? refuseStoppedHop(c.s, new URL(m.res.finalUrl ?? a.url), a.url, a.isStart);
  return probeUnusable(c, a, m.res) ? null : classifyAdmission(c, a, m);
}

/**
 * Whether the landing is refused for its path: a redirect can land on a path the requested one did not name
 * (`/bye` to `/logout` must not be visited, F27), or on an excluded one. A start URL then has nothing to crawl.
 */
function refusedLanding(c: Crawler, a: Admission, admitted: string): boolean {
  const { s } = c;
  const landed = new URL(admitted);
  const paths = addressPaths(landed);
  const maskedLanding = maskedRoute(admitted);
  // The page pass signs in with the spec of the path it is given, which is the landing's, not the requested path's:
  // a link that an anonymous page sends to a path a spec with `auth` covers would be requested with the session.
  const landedGuarded = a.foundOnGuardedPage || specForRoute(s.plan.specs, routeOfUrl(landed))?.frontmatter.auth !== undefined || (s.hasAccess && s.trustedOrigins.has(c.origin));
  if (landedGuarded && destructiveRoute(landed) !== undefined) {
    if (a.isStart) {
      throw new InfraError(`cannot crawl ${a.url}: it redirects to ${maskedLanding}, which a signed-in run never requests (logout and delete paths are skipped)`);
    }
    s.skippedByAdmission.add(maskedLanding);
    return true;
  }
  // before the re-probe: an excluded path is on the user's never-visit list, so no request goes there with the session
  if (paths.some((path) => isExcludedPath(s, path))) {
    if (a.isStart) {
      throw new InfraError(`cannot crawl ${a.url}: it lands on ${maskedLanding}, which is excluded (${excludeListsOf(s)}), so no page would be visited`);
    }
    // the path only: a query can carry a credential; both paths masked, a token can sit in either (D304)
    warnOnce(s, `link ${new URL(a.url).origin}${maskedRoute(a.url)} redirects to the excluded path ${maskedLanding}; not visited`);
    s.excludedByAdmission.add(maskedLanding);
    // as the link a probe sent to a left-out page: a landing that only a built-in list names does not leave the link out
    if (paths.some((path) => isLeftOut(s, path))) recordLeftOutByRedirect(s, maskedRoute(a.url));
    return true;
  }
  return false;
}

/**
 * The page pass will request the landing with the landing spec's sign-in, which is not the one the probe used
 * when the requested path has another or none: an anonymous `/go` that leads to `/account/settings` was probed
 * without the session, and the signed-in page may send the session on into a logout or delete path (a hop the
 * browser does not route). So the landing is asked again, with its own sign-in, before it is admitted (R2, D304).
 * A re-probe that cannot finish (more than 5 redirects, a timeout) admits nothing, as the first probe does (B5).
 * True when the landing is refused.
 */
async function refusedOnReprobe(c: Crawler, a: Admission, admitted: string): Promise<boolean> {
  const { s } = c;
  const maskedLanding = maskedRoute(admitted);
  const landingAuth = specForRoute(s.plan.specs, routeOfUrl(new URL(admitted)))?.frontmatter.auth ?? c.crawl.auth;
  if (landingAuth === undefined || landingAuth === (a.spec?.frontmatter.auth ?? c.crawl.auth)) return false;
  // The start's probe may have carried no credential and so not judged the query behind the landing's hash (D438); the session
  // that loads the page is judged here, because the re-probe asks the document alone
  if (a.isStart && leftOutByQuery(s, new URL(admitted), true)) return refuseStoppedHop(s, new URL(admitted), a.url, true) === null;
  const again = await (await authFor(s, landingAuth, a.foundOnGuardedPage)).links.check(documentUrl(admitted));
  if (again.skipped) return refuseStoppedHop(s, new URL(again.finalUrl ?? admitted), a.url, a.isStart) === null;
  // The answer is read in full (F3, D352): a re-probe that cannot finish, leaves the origin or ends anywhere but on the
  // landing is a bounce the first probe never saw, and the page pass would follow it with the landing's session.
  const bounce = reprobeBounce(s, again, admitted);
  if (bounce === null) return false;
  if (a.isStart) throw new InfraError(`cannot crawl ${a.url}: asked with its own sign-in, ${maskedLanding} ${bounce}`);
  // The landing was asked (with the session, so it is no "path not requested") and nothing is visited: the warning names
  // it, so a signed-in page that is never crawled is not silent (F14). It is on neither path list: the safety list holds
  // logout and delete paths, `excludedPaths` the ones an exclude glob names (B1, D354).
  warnOnce(s, `link ${new URL(a.url).origin}${maskedRoute(a.url)} not visited: asked with its own sign-in, ${maskedLanding} ${bounce}`);
  return true;
}

/**
 * A page a spec asked for is kept although the probe saw it leave the origin, and its pass would follow the whole chain. With
 * `exclude` set, the rest of the chain is asked by hand first: true when it leads to an excluded page of the site (D412).
 */
async function refusedThroughAnotherOrigin(c: Crawler, a: Admission, admitted: string): Promise<boolean> {
  const { leftOut, deadline } = c.s.plan;
  if (!leftOut?.length) return false;
  const http = httpFor(c.s, admitted);
  const auth = a.spec?.frontmatter.auth ?? c.crawl.auth;
  const storageState = auth !== undefined && c.s.deps.auth ? await c.s.deps.auth.storageStatePath(auth) : undefined;
  const to = await redirectIntoLeftOut(documentUrl(admitted), { globs: leftOut, deadline, ...(http ? { http } : {}), ...(storageState !== undefined ? { storageState } : {}) });
  return to !== undefined && refuseStoppedHop(c.s, new URL(to, admitted), a.url, a.isStart) === null;
}

/**
 * Whether a spec was written for `address`: the `url` of one, or an address with no language parameter that one claims.
 * Another language of the page is no stand-in for it, so it is never left out as one.
 */
function isSpecAddress(c: Crawler, address: string): boolean {
  const { specs } = c.s.plan;
  if (languageOf(address) === undefined) return specForRoute(specs, routeOfUrl(new URL(address))) !== undefined;
  // without the origin, as a route is: the crawl can have moved from the one of the base address
  const onSite = (at: string): string => {
    const { pathname, search, hash } = new URL(placeOf(at));
    return `${pathname}${search}${hash}`;
  };
  return specs.some(({ frontmatter }) => frontmatter.url !== undefined && onSite(resolveSpecUrl(c.origin, frontmatter.url)) === onSite(address));
}

/** Whether a link is crawled: probed, followed to where it lands, checked against the safety and exclude lists, and not yet visited. Its page URL, or null. */
async function admit(c: Crawler, link: string, isStart: boolean, foundOnGuardedPage = false): Promise<string | null> {
  const { s, crawl } = c;
  const url = onCrawlOrigin(c, link);
  if (url === null) return null;
  noteNamed(c.trail, url);
  const spec = specForRoute(s.plan.specs, routeOfUrl(new URL(url)));
  const cache = await authFor(s, spec?.frontmatter.auth ?? crawl.auth, foundOnGuardedPage);
  const a: Admission = { url, isStart, foundOnGuardedPage, spec, links: cache.links };
  // A link is probed and visited with the sign-in of its own spec or the crawl's, or the http access of the crawl's
  // origin: when it carries credentials a logout or delete path is not requested, as in the page pass that found
  // the link. A link found on a page that carried credentials is held to the same rule: its own probe may send
  // none, yet the run does not request `/bye` to `/logout` for the signed-in page that links to it.
  const guarded = foundOnGuardedPage || spec?.frontmatter.auth !== undefined || crawl.auth !== undefined || (s.hasAccess && s.trustedOrigins.has(c.origin));
  if (refusedByPath(c, a, guarded)) return leaveUnread(c, url);
  const parsed = new URL(url);
  if (!isStart && (leftOutByQuery(s, parsed) || leftOutByRobots(s, parsed))) return leaveUnread(c, url);
  if (!isStart && isWithheldPage(s.plan, url)) return unreadPage(c);
  // another language of a page that is crawled is not asked for
  if (!isStart && !isSpecAddress(c, url) && isLanguageVariant(c.budget, url)) return null;
  // a link back to the start page is no linked page
  if (!isStart && url !== pageUrl(crawl.startURL)) noteAsked(c.trail, url);
  c.budget.asked.add(placeOf(url));
  const probed = await probeAdmission(c, a);
  const landing = landingOfProbe(c, a, probed);
  // where the probe ended, which is not `landing.admitted` for a page that is kept as requested
  const landed = keepHashPage(probed.res.finalUrl ?? probed.res.lastUrl ?? probed.probedFrom, probed.probedFrom);
  const unread = (): null => leaveUnread(c, url, landed);
  if (landing === null) return NOTHING_THERE.has(probed.res.status) || isFile(probed.res) ? null : unread();
  if (refusedLanding(c, a, landing.admitted)) return unread();
  if (!isStart && isWithheldPage(s.plan, landing.admitted)) return unreadPage(c);
  if (await refusedOnReprobe(c, a, landing.admitted)) return unread();
  if (landing.problem === 'redirected-offsite' && (await refusedThroughAnotherOrigin(c, a, landing.admitted))) return unread();
  if (landing.problem === null) noteSent(c.trail, url, landing.admitted, c.origin);
  if (landing.problem === 'redirected-to-login' && !landing.keepRequested) {
    // crawled where it lands, as before (D173), but a reader of the report must be able to see the sign-in wall
    warnOnce(s, `${maskedRoute(url)} was redirected to the login page (${maskedRoute(landing.admitted)}); the crawl checked the login page, not the page behind it`);
  }
  // a redirect can lead to another language of a page that is crawled, and the address without the language parameter can
  // be found after a variant of it was taken; a page kept as requested is a problem to report
  const dropsAsLanguage = !isStart && !landing.keepRequested && !isSpecAddress(c, landing.admitted);
  if (dropsAsLanguage && (isLanguageVariant(c.budget, landing.admitted) || isPlainOfTaken(c.budget, landing.admitted))) return null;
  return admitPage(c.budget, cache, landing.admitted, landing.keepRequested, unread);
}

/** The jobs of one round: each admitted page at each crawl viewport. */
function roundJobs(c: Crawler, frontier: string[], round: number, widest: number): Job[] {
  const { s, crawl } = c;
  const jobs: Job[] = frontier.flatMap((url) => {
    const own = routeOfUrl(new URL(url));
    const spec = specForRoute(s.plan.specs, own);
    const route = spec ? spec.frontmatter.route : own;
    return screenPasses(crawl.viewports, crawl.colorSchemes).map((pass): Job => ({
      route,
      url,
      ...pass,
      ...(spec ? { spec } : {}),
      discover: pass.width === widest && !pass.beside,
      key: passKey(keyFor(s, route, url, pass.width), pass),
    }));
  });
  // the first page job scheduled: the start URL at its first width
  if (round === 1 && jobs[0]) jobs[0].readAppVersion = true;
  if (round === 1) for (const job of jobs) if (job.discover) job.startsCrawl = true;
  return jobs;
}

/**
 * A link that is not probed because the site refused three page loads: counted as a page that was not checked, unless the
 * run leaves it out anyway.
 */
function countUnasked(c: Crawler, link: string): void {
  const url = onCrawlOrigin(c, link);
  if (url === null) return;
  const parsed = new URL(url);
  if (leftOutByQuery(c.s, parsed) || leftOutByRobots(c.s, parsed)) return;
  if (isFurtherPage(c.budget, c.s.refusals, url)) noteNotLoaded(c.s.refusals, url);
}

/** One round: visit the frontier, then admit the links it found, in sorted order. The next frontier. */
async function crawlRound(c: Crawler, frontier: string[], round: number, widest: number): Promise<string[]> {
  const { s } = c;
  s.deps.log.info(`round ${round}: ${frontier.length} new ${frontier.length === 1 ? 'page' : 'pages'}`);
  emit(s, { type: 'round', round, pages: frontier.length });
  // each link found this round, and whether a page that carried credentials linked to it
  const discovered = new Map<string, boolean>();
  const jobs = roundJobs(c, frontier, round, widest);
  s.scheduled += jobs.length;
  const note = (found: PassLinks): void => {
    for (const url of found.links) discovered.set(url, found.guarded || discovered.get(url) === true);
  };
  try {
    await pool(jobs, s.plan.concurrency, async (job) => note(await runJob(s, job)));
    for (const found of await settleUnreached(s, true)) note(found);
    await settleLinks(s);
  } finally {
    // a crawl that broke off records what the first try said
    await settleUnreached(s, false);
  }
  if (round === 1) markDroppedStartLinks(s);
  const next: string[] = [];
  const found = [...discovered.keys()].sort();
  // addresses without a language parameter first, so that the plain page wins over its variants
  for (const url of [...found.filter((u) => languageOf(u) === undefined), ...found.filter((u) => languageOf(u) !== undefined)]) {
    // a site that refuses is not asked again (D451): what is left is counted, never probed
    if (stoppedByRefusals(s.refusals)) {
      countUnasked(c, url);
      continue;
    }
    try {
      const admitted = await admit(c, url, false, discovered.get(url) === true);
      if (admitted) next.push(admitted);
    } catch (e) {
      // an auth state that fails to load here (first matched by a link of this round) must not lose the pages
      // measured so far: it stops the crawl like a job that threw, and the partial report is written (D176)
      throw new PoolFailure(e);
    }
  }
  return next;
}

/**
 * Reads the robots.txt of the crawl origin, once, after the start URL was admitted: it is always visited. The request
 * carries `http` for a trusted origin and never a saved sign-in, and follows no redirect into a path the run keeps from.
 */
async function obeyRobots(c: Crawler, start: string[]): Promise<void> {
  const { s, origin } = c;
  const http = httpFor(s, origin);
  const file = await readRobots(origin, {
    ...(http ? { http } : {}),
    // the query rule is asked without counting: the address of robots.txt is no link of the site
    refused: (hop) => isDestructivePath(hop.pathname) || isLeftOut(s, hop.pathname) || isExcludedPath(s, hop.pathname) || hasListedQuery(hop, s.plan.excludeQuery ?? []),
  });
  if ('rules' in file) s.robots = { origin, start, rules: file.rules };
  if ('tooLarge' in file) s.warnings.push(`robots.txt of ${origin} is over ${ROBOTS_MAX_BYTES / 1000} KB; its rules are not applied`);
}

/**
 * Says how much robots.txt left out, in the report and on the terminal, so a smaller crawl is not a silent pass. When the
 * start page stands alone the line also names the way to say that the site is the user's own.
 */
function sayWhatRobotsLeftOut(c: Crawler): void {
  const links = c.s.robotsLinks.size;
  if (links === 0) return;
  const counted = `left out ${links} ${links === 1 ? 'link' : 'links'}`;
  const line =
    c.budget.visited.size <= 1
      ? `robots.txt of ${c.origin} ${counted} and only the start page was checked; --ignore-robots (or crawl.robots: ignore) checks them, and --project takes this address as the config's own app`
      : `robots.txt of ${c.origin} ${counted}; --ignore-robots (or crawl.robots: ignore) checks them`;
  c.s.warnings.push(line);
  c.s.deps.log.warn(line);
}

/**
 * What a run that the site refused says, once: the link findings the refusal explains no longer gate, and one warning
 * counts the refused checks and the pages that were not loaded after the crawl stopped.
 */
function sayRefusals(s: RunSession): void {
  if (s.refusals.refused === 0) return;
  // a page that was checked at one screen size is no page that was not checked
  for (const page of s.pages) s.refusals.notLoaded.delete(placeOf(page.url));
  s.findings = lowerRefusedLinks(s.findings, s.refusals, s.pages.filter(wasRefused).map((page) => page.url));
  const line = refusalSentence(s.refusals);
  s.warnings.push(line);
  s.deps.log.warn(line);
}

/** Visits round after round until no page is new. A crawl that stops early says what it was refused all the same. */
async function crawlRounds(c: Crawler, first: string, widest: number): Promise<number> {
  let frontier = [first];
  let round = 0;
  try {
    while (frontier.length > 0) {
      round++;
      frontier = await crawlRound(c, frontier, round, widest);
    }
  } finally {
    sayRefusals(c.s);
  }
  return round;
}

/** A crawl: admit the start URL, then visit round after round until no page is new. */
export async function runCrawl(s: RunSession): Promise<void> {
  const crawl = s.plan.crawl;
  if (!crawl) throw new InfraError('crawl mode needs plan.crawl');
  const startURL = pageUrl(crawl.startURL);
  const c: Crawler = { s, crawl, origin: new URL(startURL).origin, budget: newPageBudget(crawl.maxPages, s.refusedByLimit), trail: newLinkTrail() };
  s.trustedOrigins.add(c.origin);
  const widest = Math.max(...crawl.viewports);

  s.typedStart = startURL;
  const first = await admit(c, startURL, true);
  delete s.typedStart;
  if (first) s.startPage = first;
  let round = 0;
  if (first) {
    noteNamed(c.trail, first);
    if (crawl.obeyRobots) await obeyRobots(c, [startURL, first]);
    round = await crawlRounds(c, first, widest);
  }
  // every page that was admitted moved on to an excluded one: a crawl that checked nothing is not a pass
  if (round > 0 && s.pages.length === 0 && s.movedToLeftOut > 0) {
    throw new InfraError(`cannot crawl ${startURL}: every page of the crawl moves to an excluded path (${excludeListsOf(s)}), so nothing was checked`);
  }
  if (crawl.auth !== undefined && first) judgeLinkTrail(s, c.trail, first);
  if (s.refusedByLimit.size > 0) s.warnings.push(pageLimitSentence(crawl.maxPages, s.refusedByLimit.size));
  if (c.budget.variants.size > 0) s.warnings.push(languageSentence(c.budget.variants.size));
  sayWhatRobotsLeftOut(c);
}
