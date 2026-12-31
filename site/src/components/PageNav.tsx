import { logNav } from '../changelog-content';
import { ciNav, configNav, howNav, nav, site } from '../content';
import { tryNav } from '../try-content';
import { SectionsMenu } from './SectionsMenu';

type Page = 'try' | 'ci' | 'how' | 'log';

/**
 * The top bar of the Try it, CI, How it works and Changelog pages: the same bar as the main page, built from plain links so the
 * page needs no scroll engine and works with scripts off. Every link is relative, so it holds under /smokejumper/
 * on GitHub Pages and in a plain static folder.
 */
export function PageNav({ current }: { current: Page }) {
  const here = (page: Page) => (current === page ? 'page' : undefined);
  return (
    <header className="nav">
      <a className="skip" href="#top">
        {nav.skip}
      </a>
      <a className="nav__brand" href={tryNav.home.href} aria-label={`${site.name} ${site.version}: ${tryNav.home.label}`}>
        <img src="./favicon.svg" alt="" width="24" height="24" />
        <span>{site.name}</span>
      </a>
      <nav className="nav__links" aria-label={tryNav.sections}>
        {nav.links.map((l) => (
          <a key={l.href} href={`${tryNav.home.href}${l.href}`}>
            {l.label}
          </a>
        ))}
      </nav>
      <SectionsMenu
        label={nav.menu}
        landmark={tryNav.sections}
        links={nav.links}
        base={tryNav.home.href}
        pages={[{ ...ciNav, current: current === 'ci' }, { ...howNav, current: current === 'how' }, configNav, { ...logNav, current: current === 'log' }]}
      />
      <nav className="nav__end" aria-label={tryNav.pages}>
        <a className="nav__ext nav__log" href={logNav.href} aria-current={here('log')}>
          {logNav.label}
        </a>
        <a className="nav__ext" href={site.repo} rel="noopener">
          {nav.github}
        </a>
        <a className="nav__ext nav__npm" href={site.npm} rel="noopener">
          {nav.npm}
        </a>
        <a className="nav__try" href={tryNav.href} aria-current={here('try')}>
          {tryNav.label}
        </a>
        <a className="nav__try nav__ci" href={ciNav.href} aria-current={here('ci')}>
          {ciNav.label}
        </a>
        <a className="nav__try nav__how" href={howNav.href} aria-current={here('how')}>
          {howNav.label}
        </a>
        <a className="btn btn--solid btn--sm" href={tryNav.home.href}>
          {tryNav.home.label}
        </a>
      </nav>
    </header>
  );
}
