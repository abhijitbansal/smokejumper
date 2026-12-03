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

export function specFileName(route: string, taken: Set<string>): string {
  const slug = segmentsOf(route)
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => s.replace(/\[+\.{0,3}([^\]]+)\]+/g, '$1'))
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const stem = slug === '' ? 'index' : slug;
  let name = `${stem}.md`;
  for (let n = 2; taken.has(name); n++) name = `${stem}-${n}.md`;
  return name;
}
