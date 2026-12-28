// The functions of the `keyboard` check that run in the page (D602). Each is sent as its own source, so it refers to nothing
// but the page's globals and its arguments.

/** What the page keeps for one walk with the Tab key: the elements that had focus, and where everything was before it. */
export interface Walk {
  /** The element that has focus, through open shadow roots; null when nothing of the page has. */
  active(): HTMLElement | null;
  /** The elements that had focus, in the order they were first met; `id` of one is its place here, from 1. */
  seen: HTMLElement[];
  was: HTMLElement | null;
  x: number;
  y: number;
  scrolled: Array<{ box: Element; left: number; top: number }>;
}

export function startWalk(): Walk {
  const active = (): HTMLElement | null => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return at === document.body || at === document.documentElement ? null : (at as HTMLElement | null);
  };
  const scrolled = [...document.querySelectorAll('*')]
    .filter((box) => box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth)
    .map((box) => ({ box, left: box.scrollLeft, top: box.scrollTop }));
  return { active, seen: [], was: active(), x: window.scrollX, y: window.scrollY, scrolled };
}

export interface Step {
  /** 0: nothing of the page has focus */
  id: number;
  fresh: boolean;
  /** An element that holds several stops of its own, or takes the Tab key as text does: it is no trap to stay on it. */
  opaque: boolean;
}

export function stepOf(walk: Walk): Step {
  const el = walk.active();
  if (el === null) return { id: 0, fresh: false, opaque: false };
  let at = walk.seen.indexOf(el);
  const fresh = at === -1;
  if (fresh) at = walk.seen.push(el) - 1;
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const opaque =
    /^(?:iframe|frame|video|audio|object|embed|textarea)$/i.test(el.tagName) ||
    el.tagName.includes('-') ||
    el.shadowRoot !== null ||
    el.isContentEditable ||
    (el.tagName === 'INPUT' && /^(?:date|time|month|week|datetime-local|color)$/.test(type)) ||
    el.closest('.monaco-editor, .cm-editor, .CodeMirror, .ace_editor') !== null;
  return { id: at + 1, fresh, opaque };
}

/**
 * Whether the focused element is drawn the same with and without focus, as far as computed styles tell: outline, box
 * shadow, border, background, colour and text decoration of it, of every element around it and of their pseudo-elements.
 * Null for an element that this check does not judge: one that is not to be seen, or that shows a caret.
 */
export function looksSame(walk: Walk): boolean | null {
  const el = walk.active();
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return null;
  const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1));
  const typed = el.tagName === 'INPUT' && !/^(?:button|submit|reset|checkbox|radio|image|range|file)$/.test((el.getAttribute('type') ?? 'text').toLowerCase());
  // a caret, or a focus style of its own inside it, is not seen from here
  const within = /^(?:textarea|iframe|frame|video|audio|object|embed)$/i.test(el.tagName) || el.tagName.includes('-') || el.shadowRoot !== null || el.isContentEditable;
  if (typed || within || hit === null || !(el.contains(hit) || hit.contains(el))) return null;
  const nodes: Element[] = [];
  for (let node: Element | null = el; node; node = node.parentElement) nodes.push(node);
  const drawn = (s: CSSStyleDeclaration): string =>
    [
      s.outlineStyle === 'none' ? '' : [s.outlineStyle, s.outlineWidth, s.outlineColor, s.outlineOffset],
      s.boxShadow,
      [s.borderTopStyle, s.borderTopWidth, s.borderTopColor, s.borderRightStyle, s.borderRightWidth, s.borderRightColor],
      [s.borderBottomStyle, s.borderBottomWidth, s.borderBottomColor, s.borderLeftStyle, s.borderLeftWidth, s.borderLeftColor],
      [s.backgroundColor, s.backgroundImage, s.color],
      s.textDecorationLine === 'none' ? '' : [s.textDecorationLine, s.textDecorationColor, s.textDecorationStyle, s.textDecorationThickness],
    ].join();
  const read = (): string =>
    nodes
      .flatMap((node) =>
        [null, '::before', '::after'].map((pseudo) => {
          const style = getComputedStyle(node, pseudo);
          return pseudo !== null && (style.content === 'none' || style.content === 'normal') ? '' : drawn(style);
        }),
      )
      .join('|');
  const focused = read();
  el.blur();
  const blurred = read();
  el.focus({ preventScroll: true });
  return focused === blurred;
}

/** Takes focus off the focused element and gives it back, for the two pictures of it. */
export function setFocus([walk, on]: [Walk, boolean]): void {
  const held = walk as Walk & { held?: HTMLElement | null };
  if (on) held.held?.focus({ preventScroll: true });
  else {
    held.held = walk.active();
    held.held?.blur();
  }
}

export interface Named {
  selector: string;
  name: string;
  /** the index of the first pattern of the spec that hides it, or -1 */
  ignored: number;
}

export interface TrapFacts {
  members: Named[];
  /** how many controls of the page are outside them: from inside, Tab gets to none of these */
  missed: number;
}

export type CssPath = (el: Element) => string;

/**
 * What a trap of these elements is, or null when they may hold the Tab key: they are part of a dialog, a menu or a list
 * box, or of a box that stays on the screen, a dialog is open, or the page has no control outside them.
 */
export function trapFacts([walk, ids, cssPath, patterns]: [Walk, number[], CssPath, string[]]): TrapFacts | null {
  const members = ids.map((id) => walk.seen[id - 1]!);
  const holds = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [role="grid"], [role="treegrid"], [role="tree"]';
  const fixed = (el: Element): boolean => {
    for (let node: Element | null = el; node; node = node.parentElement) if (getComputedStyle(node).position === 'fixed') return true;
    return false;
  };
  const shown = (el: Element): boolean => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  if (members.some((el) => el.closest(holds) !== null || fixed(el))) return null;
  if ([...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')].some(shown)) return null;
  const radios = new Set(members.filter((el) => el.matches('input[type="radio"]')).map((el) => (el as HTMLInputElement).name));
  const controls = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]')];
  const missed = controls.filter(
    (el) =>
      el.tabIndex >= 0 &&
      !members.includes(el) &&
      !el.matches(':disabled') &&
      !(el.matches('input[type="radio"]') && radios.has((el as HTMLInputElement).name)) &&
      el.closest('[inert]') === null &&
      el.getClientRects().length > 0 &&
      shown(el),
  ).length;
  if (missed === 0) return null;
  const named = (el: HTMLElement): Named => ({
    selector: cssPath(el),
    name: (el.getAttribute('aria-label') ?? el.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    ignored: patterns.findIndex((pattern) => el.closest(pattern) !== null),
  });
  return { members: members.map(named), missed };
}

/** Puts focus and every scroll position back where `startWalk` found them. */
export function endWalk(walk: Walk): void {
  walk.active()?.blur();
  walk.was?.focus({ preventScroll: true });
  for (const { box, left, top } of walk.scrolled) box.scrollTo({ left, top, behavior: 'instant' });
  window.scrollTo({ left: walk.x, top: walk.y, behavior: 'instant' });
}
