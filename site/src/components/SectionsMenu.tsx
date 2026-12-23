import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { menuAfter, type MenuEvent } from '../lib/menu';

export type MenuLink = { readonly label: string; readonly href: string };

/**
 * The section links of the top bar under 76 rem, where the bar has no room for them (T24). A native <details>, so
 * every section is reachable with scripts off, on the Try it page that is built into plain markup and on any phone.
 * The script adds what a menu is expected to do: Escape closes it and the focus goes back to its button, and a link,
 * a click outside or the focus leaving it closes it too. From 76 rem the bar's own list shows and this is hidden.
 */
export function SectionsMenu({
  label,
  landmark,
  links,
  base = '',
  pages = [],
  onGo,
}: {
  /** The text of the button. */
  label: string;
  /** The name of the navigation landmark inside the menu. */
  landmark: string;
  links: readonly MenuLink[];
  /** In front of each href: the Try it page links to the other page. */
  base?: string;
  /** Other pages, listed after the sections, for a screen too narrow to hold their link in the bar. */
  pages?: readonly (MenuLink & { readonly current?: boolean })[];
  /** The main page glides to the section; without it a link is a plain link. */
  onGo?: (e: MouseEvent, href: string) => void;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const button = useRef<HTMLElement>(null);

  const close = (event: MenuEvent) => {
    const el = root.current;
    if (!el) return;
    const next = menuAfter(el.open, event);
    el.open = next.open;
    if (next.focusButton) button.current?.focus();
  };

  useEffect(() => {
    const away = (e: Event) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target)) close('outside');
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close('escape');
  };

  return (
    <details ref={root} className="nav__menu" onKeyDown={onKeyDown}>
      <summary ref={button} className="nav__menu-btn">
        {label}
      </summary>
      <nav className="nav__menu-list" aria-label={landmark}>
        <ul>
          {links.map((l) => (
            <li key={l.href}>
              <a
                href={`${base}${l.href}`}
                onClick={(e) => {
                  onGo?.(e, l.href);
                  close('link');
                }}
              >
                {l.label}
              </a>
            </li>
          ))}
          {pages.map((p) => (
            <li key={p.href} className="nav__menu-page">
              <a href={p.href} aria-current={p.current ? 'page' : undefined} onClick={() => close('link')}>
                {p.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </details>
  );
}
