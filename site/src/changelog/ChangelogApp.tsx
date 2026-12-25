import readme from '../../../README.md?raw';
import { kindLabel, logFull, logHero, released } from '../changelog-content';
import { Headline } from '../components/Head';
import { PageNav } from '../components/PageNav';
import { inline, releases, type Change, type Release } from '../lib/changelog';

const all = releases(readme);
const idOf = (version: string) => `v${version}`;

function Text({ text }: { text: string }) {
  return (
    <>
      {inline(text).map((p, i) =>
        p.type === 'code' ? (
          <code key={i} className="try-code try-code--long">
            {p.text}
          </code>
        ) : p.type === 'link' ? (
          <a key={i} href={p.href} rel="noopener">
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

function Item({ item }: { item: Change }) {
  return (
    <li>
      {item.lead ? (
        <strong>
          <Text text={item.lead} />
        </strong>
      ) : null}
      <Text text={item.text} />
    </li>
  );
}

function ReleaseBlock({ release }: { release: Release }) {
  const id = idOf(release.version);
  const day = released[release.version];
  return (
    <section id={id} className="block try-sec" aria-labelledby={`${id}-title`}>
      <div className="wrap try-sec__grid log__grid">
        <div className="try-sec__head">
          <h2 id={`${id}-title`} className="display display--try">
            {release.version}
          </h2>
          {day ? <p className="log__day">{day}</p> : null}
        </div>
        <div className="log__groups">
          {release.groups.map((g) => (
            <div key={g.kind} className={`log__group log__group--${g.kind}`}>
              <h3 className="log__kind">{kindLabel[g.kind]}</h3>
              <ul className="log__items">
                {g.items.map((item) => (
                  <Item key={item.lead + item.text} item={item} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function ChangelogApp() {
  return (
    <>
      <PageNav current="log" />
      <main id="top" className="try log">
        <header className="log__hero">
          <div className="wrap log__intro">
            <Headline head={logHero.title} as="h1" className="display display--hook" />
            <p className="lede">{logHero.sub}</p>
          </div>
        </header>
        <nav className="try-toc" aria-label={logHero.toc}>
          <div className="wrap">
            <ul>
              {all.map((r) => (
                <li key={r.version}>
                  <a href={`#${idOf(r.version)}`}>{r.version}</a>
                </li>
              ))}
            </ul>
          </div>
        </nav>
        {all.map((r) => (
          <ReleaseBlock key={r.version} release={r} />
        ))}
      </main>
      <footer className="try-foot">
        <div className="wrap">
          <p>
            <a href={logFull.href} rel="noopener">
              {logFull.label}
            </a>
          </p>
        </div>
      </footer>
    </>
  );
}
