export function isDynamicRoute(route: string): boolean {
  return /\[/.test(route);
}

function segmentsOf(path: string): string[] {
  const clean = path.split('#')[0]?.split('?')[0] ?? '';
  return clean.split('/').filter((s) => s !== '');
}

function matchSegments(pattern: string[], pi: number, parts: string[], si: number): boolean {
  if (pi === pattern.length) return si === parts.length;
  const seg = pattern[pi] as string;
  if (/^\[\[\.\.\.[^\]]+\]\]$/.test(seg)) {
    for (let take = parts.length - si; take >= 0; take--) {
      if (matchSegments(pattern, pi + 1, parts, si + take)) return true;
    }
    return false;
  }
  if (/^\[\.\.\.[^\]]+\]$/.test(seg)) {
    for (let take = parts.length - si; take >= 1; take--) {
      if (matchSegments(pattern, pi + 1, parts, si + take)) return true;
    }
    return false;
  }
  if (si >= parts.length) return false;
  if (/^\[[^\]]+\]$/.test(seg) || seg === parts[si]) return matchSegments(pattern, pi + 1, parts, si + 1);
  return false;
}

export function routeMatches(route: string, pathname: string): boolean {
  const pattern = segmentsOf(route).filter((s) => !/^\(.*\)$/.test(s));
  return matchSegments(pattern, 0, segmentsOf(pathname), 0);
}

/** The slug of a route: '/' is 'index', '/products/[id]' is 'products-id'; route groups and punctuation are dropped. */
function routeSlug(route: string): string {
  const slug = segmentsOf(route)
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => s.replace(/\[+\.{0,3}([^\]]+)\]+/g, '$1'))
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'index' : slug;
}

/** `stem` with the first of '', -2, -3, ... appended (before `suffix`) that `isTaken` does not refuse. */
function firstFree(stem: string, suffix: string, isTaken: (name: string) => boolean): string {
  let name = `${stem}${suffix}`;
  for (let n = 2; isTaken(name); n++) name = `${stem}-${n}${suffix}`;
  return name;
}

export function specFileName(route: string, taken: Set<string>): string {
  return firstFree(routeSlug(route), '.md', (name) => taken.has(name));
}

/** The id of a draft for `route`: the slug specFileName uses ('/' is 'index', '/products/[id]' is 'products-id'); a taken id gets -2, -3, ... */
export function specIdForRoute(route: string, taken: ReadonlySet<string>): string {
  return firstFree(routeSlug(route), '', (id) => taken.has(id));
}
