import type { APIRequestContext } from 'playwright';

/**
 * `robots.txt` for a crawl (D439). The file is input from the site: it is bounded, matched without regular expressions and
 * fetched from the crawl origin only. Whatever cannot be read means no rules, never an error.
 */
export interface RobotsRules {
  /** Whether the rules let `url` (its path and query) be requested. */
  allows(url: URL): boolean;
}

export const ROBOTS_MAX_BYTES = 500_000;
const ROBOTS_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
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
    } else if ((key === 'allow' || key === 'disallow') && group !== undefined) {
      takingAgents = false;
      if (value !== '') group.rules.push({ allow: key === 'allow', pattern: sameForm(value) });
    }
  }
  return groups;
}

/** Whether `path` begins with what `pattern` says: `*` is any text, a final `$` the end. Linear: no backtracking. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const [head = '', ...rest] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(head)) return false;
  const tail = anchored ? rest.pop() : undefined;
  let at = head.length;
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!anchored) return true;
  if (tail === undefined) return path.length === head.length;
  return path.endsWith(tail) && path.length - tail.length >= at;
}

/** The rules for smokejumper: those of the groups that name it, else those of `*`. The longest match wins, Allow a tie. */
export function parseRobots(text: string): RobotsRules {
  const groups = groupsOf(text);
  const named = groups.filter((group) => group.agents.includes(AGENT));
  const rules = (named.length > 0 ? named : groups.filter((group) => group.agents.includes('*'))).flatMap((group) => group.rules);
  return {
    allows: (url) => {
      const path = sameForm(url.pathname + url.search);
      let best: Rule | undefined;
      for (const rule of rules) {
        const longer = best === undefined || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow);
        if (longer && matches(rule.pattern, path)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}

/** What reading `robots.txt` gave: rules, nothing, or a file too large to take. */
export type RobotsFile = { rules: RobotsRules } | { tooLarge: true } | Record<string, never>;

/**
 * Asks `origin` for `/robots.txt`: 5 s for the whole chain, redirects followed by hand on the origin only and never into a
 * path `refused` names, at most 500 KB, only `text/plain`.
 */
export async function readRobots(request: APIRequestContext, origin: string, refused: (hop: URL) => boolean): Promise<RobotsFile> {
  const deadline = Date.now() + ROBOTS_TIMEOUT_MS;
  let current = new URL('/robots.txt', origin);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const timeout = deadline - Date.now();
      if (timeout <= 0) return {};
      const res = await request.fetch(current.href, { method: 'GET', maxRedirects: 0, timeout, failOnStatusCode: false });
      const location = res.headers()['location'];
      if (res.status() >= 300 && res.status() < 400 && location !== undefined) {
        const next = new URL(location, current);
        if (next.origin !== origin || refused(next)) return {};
        current = next;
        continue;
      }
      const type = (res.headers()['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase();
      if (!res.ok() || type !== 'text/plain') return {};
      const body = await res.body();
      return body.length > ROBOTS_MAX_BYTES ? { tooLarge: true } : { rules: parseRobots(body.toString('utf8')) };
    }
  } catch {
    // unreachable, too slow or a location that is no URL: no rules
  }
  return {};
}
