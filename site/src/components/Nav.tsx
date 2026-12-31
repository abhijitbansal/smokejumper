import type { MouseEvent } from 'react';
import { logNav } from '../changelog-content';
import { ciNav, configNav, howNav, nav, site } from '../content';
import { scrollToTarget } from '../lib/engine';
import { tryNav } from '../try-content';
import { SectionsMenu } from './SectionsMenu';

const go = (e: MouseEvent, href: string) => {
  e.preventDefault();
  scrollToTarget(href);
};

export function Nav() {
  return (
    <header className="nav">
      <a className="skip" href="#top">
        {nav.skip}
      </a>
      <a className="nav__brand" href="#top" onClick={(e) => go(e, '#drop')} aria-label={`${site.name} ${site.version}`}>
        <img src="./favicon.svg" alt="" width="24" height="24" />
        <span>{site.name}</span>
      </a>
      <nav className="nav__links" aria-label="Sections">
        {nav.links.map((l) => (
          <a key={l.href} href={l.href} onClick={(e) => go(e, l.href)}>
            {l.label}
          </a>
        ))}
      </nav>
      <SectionsMenu label={nav.menu} landmark="Sections" links={nav.links} pages={[ciNav, howNav, configNav, logNav]} onGo={go} />
      <nav className="nav__end" aria-label={tryNav.pages}>
        <a className="nav__ext nav__log" href={logNav.href}>
          {logNav.label}
        </a>
        <a className="nav__ext" href={site.repo} rel="noopener">
          {nav.github}
        </a>
        <a className="nav__ext nav__npm" href={site.npm} rel="noopener">
          {nav.npm}
        </a>
        {/* a page of its own, not a section: a plain link, no scroll handler */}
        <a className="nav__try" href={tryNav.href}>
          {tryNav.label}
        </a>
        <a className="nav__try nav__ci" href={ciNav.href}>
          {ciNav.label}
        </a>
        <a className="nav__try nav__how" href={howNav.href}>
          {howNav.label}
        </a>
        <a className="btn btn--solid btn--sm" href={nav.cta.href} onClick={(e) => go(e, nav.cta.href)}>
          {nav.cta.label}
        </a>
      </nav>
    </header>
  );
}
