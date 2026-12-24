export function cssPath(el: Element): string {
  const esc = (s: string): string => CSS.escape(s);
  const unique = (sel: string): boolean => {
    try {
      return document.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  const generatedId = (id: string): boolean => /^:/.test(id) || /\d{4,}/.test(id);
  const usableId = (e: Element): boolean => e.id !== '' && !generatedId(e.id) && unique('#' + esc(e.id));

  if (usableId(el)) return '#' + esc(el.id);
  const tid = el.getAttribute('data-testid');
  if (tid !== null) {
    const sel = '[data-testid="' + tid.replace(/"/g, '\\"') + '"]';
    if (unique(sel)) return sel;
  }
  const parts: string[] = [];
  let sel = '';
  let node: Element | null = el;
  for (let depth = 0; node !== null && node !== document.documentElement && depth < 5; depth++) {
    const cur: Element = node;
    if (depth > 0 && usableId(cur)) {
      parts.unshift('#' + esc(cur.id));
      sel = parts.join(' > ');
      if (unique(sel)) return sel;
      break;
    }
    const classes = Array.from(cur.classList)
      .filter((c) => c.length <= 30)
      .slice(0, 2)
      .map((c) => '.' + esc(c))
      .join('');
    const parent: Element | null = cur.parentElement;
    let nth = '';
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
      if (same.length > 1) nth = ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
    }
    parts.unshift(cur.tagName.toLowerCase() + classes + nth);
    sel = parts.join(' > ');
    if (unique(sel)) return sel;
    node = parent;
  }
  return sel;
}

export const planted: number = 'a type fault';
