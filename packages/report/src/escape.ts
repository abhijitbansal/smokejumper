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

/** `cutText`, but at the end of a word: a sentence that stops inside one reads like a fault of the page. A word so long that half of the text would go with it is cut. */
export function cutWords(text: string, max: number): string {
  const cut = cutText(text, max);
  if (cut === text) return text;
  const kept = cut.slice(0, -1);
  const next = text.charAt(kept.length);
  const whole = (/\s/.test(next) ? kept : kept.replace(/\s+\S*$/, '')).replace(/[\s,;:–-]+$/, '');
  return whole.length * 2 < kept.length ? cut : `${whole}…`;
}

export function relativeHref(path: string): string {
  return escapeHtml(encodeURI(path.replace(/^\/+/, '')));
}
