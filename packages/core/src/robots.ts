import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline, type Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { HttpOptions } from '@smokejumper/spec';

/**
 * `robots.txt` for a crawl (D439). The file is input from the site: it is read as a stream and bounded, matched without
 * regular expressions and fetched from the crawl origin only. Whatever cannot be read means no rules, never an error.
 */
export interface RobotsRules {
  /** Whether the rules let `url` (its path and query) be requested. */
  allows(url: URL): boolean;
}

export const ROBOTS_MAX_BYTES = 500_000;
const ROBOTS_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
const MAX_RULES = 1000;
const MAX_PATTERN_CHARS = 500;
const MAX_PATH_CHARS = 2000;
const AGENT = 'smokejumper';

interface Rule {
  allow: boolean;
  pattern: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

/** A path and a rule written the same way: unreserved characters bare, other escapes upper case, no raw non-ASCII. */
function sameForm(value: string): string {
  return value
    .replace(/[^\x00-\x7F]+/g, (text) => encodeURI(text))
    .replace(/%([0-9a-fA-F]{2})/g, (_escape, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9\-._~]/.test(char) ? char : `%${hex.toUpperCase()}`;
    });
}

/** The product token of a `User-agent` line: `SmokeJumper/1.0` is `smokejumper`. */
const agentOf = (value: string): string => (value.startsWith('*') ? '*' : (/^[a-z_-]*/.exec(value.toLowerCase())?.[0] ?? ''));

function groupsOf(text: string): Group[] {
  const groups: Group[] = [];
  let group: Group | undefined;
  let takingAgents = false;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const content = line.split('#', 1)[0] as string;
    const colon = content.indexOf(':');
    if (colon < 0) continue;
    const key = content.slice(0, colon).trim().toLowerCase();
    const value = content.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (group === undefined || !takingAgents) {
        group = { agents: [], rules: [] };
        groups.push(group);
        takingAgents = true;
      }
      group.agents.push(agentOf(value));
    } else {
      // any other line ends the list of agents: a group with only `Crawl-delay` is not joined to the next one
      takingAgents = false;
      if ((key === 'allow' || key === 'disallow') && group !== undefined && value !== '') group.rules.push({ allow: key === 'allow', pattern: sameForm(value) });
    }
  }
  return groups;
}

/** A part of a pattern between two stars, with the table that lets a search for it go on where it is. */
interface Part {
  text: string;
  /** for each prefix of `text`, how many of its characters are also its end */
  back: Int32Array;
}

/** A rule with its pattern split once, when the file is read. */
interface Compiled {
  allow: boolean;
  /** the length of the pattern as written: the longest match wins */
  length: number;
  head: string;
  parts: Part[];
  /** the pattern ends in `$` */
  anchored: boolean;
  /** what an anchored path ends with: the text after the last star, or none when there is no star */
  tail: string | undefined;
}

function partOf(text: string): Part {
  const back = new Int32Array(text.length);
  for (let i = 1, k = 0; i < text.length; i++) {
    while (k > 0 && text[i] !== text[k]) k = back[k - 1] as number;
    if (text[i] === text[k]) k++;
    back[i] = k;
  }
  return { text, back };
}

function compile({ allow, pattern }: Rule): Compiled {
  const anchored = pattern.endsWith('$');
  const [head = '', ...rest] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  const tail = anchored ? rest.pop() : undefined;
  return { allow, length: pattern.length, head, parts: rest.map(partOf), anchored, tail };
}

/** Where `part` first ends in `path` at or after `from`, or -1. The path is read once, whatever the part (Knuth, Morris, Pratt). */
function endOf(path: string, { text, back }: Part, from: number): number {
  if (text === '') return from;
  for (let i = from, k = 0; i < path.length; i++) {
    while (k > 0 && path[i] !== text[k]) k = back[k - 1] as number;
    if (path[i] === text[k] && ++k === text.length) return i + 1;
  }
  return -1;
}

/** Whether `path` begins with what the rule says: `*` is any text, a final `$` the end, which a cut path does not show. */
function matches(rule: Compiled, path: string, isCut: boolean): boolean {
  if (!path.startsWith(rule.head)) return false;
  let at = rule.head.length;
  for (const part of rule.parts) {
    at = endOf(path, part, at);
    if (at < 0) return false;
  }
  if (!rule.anchored) return true;
  if (isCut) return false;
  if (rule.tail === undefined) return path.length === rule.head.length;
  return path.endsWith(rule.tail) && path.length - rule.tail.length >= at;
}

/**
 * The rules for smokejumper: those of the groups that name it, else those of `*`. The longest match wins, Allow a tie. A file
 * is input from the site, so what is taken of it is bounded: 1,000 rules of at most 500 characters, matched against the
 * first 2,000 characters of a path.
 */
export function parseRobots(text: string): RobotsRules {
  const groups = groupsOf(text);
  const named = groups.filter((group) => group.agents.includes(AGENT));
  const rules = (named.length > 0 ? named : groups.filter((group) => group.agents.includes('*')))
    .flatMap((group) => group.rules)
    .filter((rule) => rule.pattern.length <= MAX_PATTERN_CHARS)
    .slice(0, MAX_RULES)
    .map(compile);
  return {
    allows: (url) => {
      const whole = sameForm(url.pathname + url.search);
      const path = whole.slice(0, MAX_PATH_CHARS);
      let best: Compiled | undefined;
      for (const rule of rules) {
        const longer = best === undefined || rule.length > best.length || (rule.length === best.length && rule.allow);
        if (longer && matches(rule, path, path.length < whole.length)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}

/** What reading `robots.txt` gave: rules, nothing, or a file too large to take. */
export type RobotsFile = { rules: RobotsRules } | { tooLarge: true } | Record<string, never>;

const UNPACKERS: ReadonlyMap<string, () => Transform> = new Map<string, () => Transform>([
  ['gzip', createGunzip],
  ['x-gzip', createGunzip],
  ['deflate', createInflate],
  ['br', createBrotliDecompress],
]);

/** The headers of one request: what `http` adds goes out as it does to a page of the run, credentials up front. */
function headersFor(http: HttpOptions | undefined): Record<string, string> {
  const { credentials, headers = {} } = http ?? {};
  return {
    accept: '*/*',
    'accept-encoding': 'gzip, deflate, br',
    'user-agent': AGENT,
    ...(credentials ? { authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` } : {}),
    ...Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])),
  };
}

/** One GET that follows no redirect: the answer's status and headers, its body still unread. */
function get(url: URL, http: HttpOptions | undefined, signal: AbortSignal): Promise<IncomingMessage> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const tls = url.protocol === 'https:' && http?.ignoreHTTPSErrors === true ? { rejectUnauthorized: false } : {};
    send(url, { headers: headersFor(http), signal, agent: false, ...tls }, resolve)
      .on('error', reject)
      .end();
  });
}

/** The body of `res` unpacked, or null as soon as it is over `max` bytes: what follows is not read. */
async function bodyWithin(res: IncomingMessage, max: number): Promise<Buffer | null> {
  const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  let body: Readable = res;
  if (encoding !== 'identity') {
    const unpacker = UNPACKERS.get(encoding);
    if (unpacker === undefined) throw new Error('a packing that is not read');
    body = pipeline(res, unpacker(), () => undefined);
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Asks `origin` for `/robots.txt`: 5 s for the whole chain and its body, redirects followed by hand on the origin only and
 * never into an address `refused` names. The status and the type are read before the body, and at most 500 KB of it,
 * unpacked. It never throws.
 */
export async function readRobots(origin: string, { http, refused }: { http?: HttpOptions; refused: (hop: URL) => boolean }): Promise<RobotsFile> {
  const signal = AbortSignal.timeout(ROBOTS_TIMEOUT_MS);
  try {
    let current = new URL('/robots.txt', origin);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await get(current, http, signal);
      try {
        const status = res.statusCode ?? 0;
        const { location } = res.headers;
        if (status >= 300 && status < 400 && location !== undefined) {
          const next = new URL(location, current);
          if (next.origin !== origin || refused(next)) return {};
          current = next;
          continue;
        }
        const type = (res.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase();
        if (status < 200 || status > 299 || type !== 'text/plain') return {};
        const body = await bodyWithin(res, ROBOTS_MAX_BYTES);
        return body === null ? { tooLarge: true } : { rules: parseRobots(body.toString('utf8')) };
      } finally {
        res.destroy();
      }
    }
  } catch {
    // unreachable, too slow, a body that does not unpack or a location that is no URL: no rules
  }
  return {};
}
