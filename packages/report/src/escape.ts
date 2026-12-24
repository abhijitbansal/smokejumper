export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** At most `max` characters, the `…` included; counted in code points, so a surrogate pair is never split. `end` keeps the last ones. */
export function cutText(text: string, max: number, keep: 'start' | 'end' = 'start'): string {
  const points = [...text];
  if (points.length <= max) return text;
  if (max <= 0) return '';
  return keep === 'start' ? `${points.slice(0, max - 1).join('')}…` : `…${points.slice(points.length - max + 1).join('')}`;
}

export function relativeHref(path: string): string {
  return escapeHtml(encodeURI(path.replace(/^\/+/, '')));
}
