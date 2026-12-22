import { Flow, Sequence, Tree } from '../components/Diagram';
import { Headline } from '../components/Head';
import { PageNav } from '../components/PageNav';
import { Lines, Rich, Section } from '../components/Prose';
import {
  command,
  comparing,
  config,
  crawl,
  files,
  howFooter,
  howHero,
  howToc,
  limits,
  model,
  needs,
  page,
  parts,
  verdict,
  type Need,
} from '../how-content';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';
import { Still } from '../scene/Still';

const rows = (lines: readonly string[]) => lines.map((text) => ({ text }));

function Hero() {
  return (
    <header className="try-hero">
      <div className="try-hero__still" aria-hidden="true">
        <Still />
      </div>
      <div className="wrap try-hero__inner">
        <p className="eyebrow hero-in" style={stagger(0)}>
          {howHero.kicker}
        </p>
        <Headline head={howHero.title} as="h1" className="display display--hook hero-in" />
        <p className="lede hero-in" style={stagger(2)}>
          {howHero.sub}
        </p>
        <ul className="chips hero-in" style={stagger(3)} aria-label={needs.kicker}>
          {howHero.chips.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </div>
    </header>
  );
}

function Toc() {
  return (
    <nav className="try-toc" aria-label={howToc.label}>
      <div className="wrap">
        <p className="label try-toc__label">{howToc.label}</p>
        <ul>
          {howToc.items.map((t) => (
            <li key={t.id}>
              <a href={`#${t.id}`}>{t.label}</a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

/** Cards with a name and a sentence, in one or two columns. */
function Points({ items }: { items: readonly Need[] }) {
  return (
    <ul className="how-points">
      {items.map((p, i) => (
        <li key={p.name} className="try-card" data-reveal style={stagger(i % 2)}>
          <h3 className="try-card__title">{p.name}</h3>
          <p className="try-p">
            <Rich text={p.body} />
          </p>
          {p.yaml ? (
            <pre className="excerpt" tabIndex={0}>
              <code>{p.yaml.join('\n')}</code>
            </pre>
          ) : null}
          {p.lines ? <Lines lines={rows(p.lines)} /> : null}
        </li>
      ))}
    </ul>
  );
}

function Note({ text }: { text: string }) {
  return (
    <p className="try-p" data-reveal>
      <Rich text={text} />
    </p>
  );
}

function Needs() {
  return (
    <Section id={needs.id} kicker={needs.kicker} title={needs.title} body={needs.body}>
      <Points items={needs.required} />
      <h3 className="label how-label">{needs.optionalLabel}</h3>
      <Points items={needs.optional} />
    </Section>
  );
}

function Parts() {
  return (
    <Section id={parts.id} kicker={parts.kicker} title={parts.title} body={parts.body} wide>
      <Flow data={parts.architecture} />
      <Note text={parts.packagesNote} />
      <Flow data={parts.packages} />
      <Note text={parts.rule} />
    </Section>
  );
}

function Command() {
  return (
    <Section id={command.id} kicker={command.kicker} title={command.title} body={command.body} wide>
      <Lines lines={[{ text: command.line }]} />
      <Sequence data={command.sequence} />
    </Section>
  );
}

function Files() {
  return (
    <Section id={files.id} kicker={files.kicker} title={files.title} body={files.body} wide>
      <Tree data={files.project} />
      <Tree data={files.home} />
      <Lines lines={[{ text: files.skillsLine }]} />
      <Tree data={files.skills} />
    </Section>
  );
}

function Config() {
  return (
    <Section id={config.id} kicker={config.kicker} title={config.title} body={config.body} wide>
      <Points items={config.cards} />
      <p className="try-p" data-reveal>
        <a href={`${limits.refBase}config.md`} rel="noopener">
          {config.more}
        </a>
      </p>
    </Section>
  );
}

function Crawl() {
  return (
    <Section id={crawl.id} kicker={crawl.kicker} title={crawl.title} body={crawl.body} wide>
      <Sequence data={crawl.sequence} />
      <Points items={crawl.rules} />
    </Section>
  );
}

function OnePage() {
  return (
    <Section id={page.id} kicker={page.kicker} title={page.title} body={page.body} wide>
      <Sequence data={page.sequence} />
      <Note text={page.checksNote} />
    </Section>
  );
}

function Verdict() {
  return (
    <Section id={verdict.id} kicker={verdict.kicker} title={verdict.title} body={verdict.body} wide>
      <Flow data={verdict.flow} />
      <Note text={verdict.gates} />
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{verdict.exitsLabel}</h3>
        <dl className="how-exits">
          {verdict.exits.map((e) => (
            <div key={e.code}>
              <dt>{e.code}</dt>
              <dd>{e.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}

function Model() {
  return (
    <Section id={model.id} kicker={model.kicker} title={model.title} body={model.body} wide>
      <Points items={model.uses} />
      <Sequence data={model.sequence} />
      <Note text={`${model.noLabel}:`} />
      <Lines lines={rows(model.noLines)} />
    </Section>
  );
}

function Comparing() {
  return (
    <Section id={comparing.id} kicker={comparing.kicker} title={comparing.title} body={comparing.body} wide>
      <Points items={comparing.points} />
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{comparing.commandsLabel}</h3>
        <Lines lines={rows(comparing.lines)} />
        <p className="note">
          <Rich text={comparing.slash} />
        </p>
      </div>
    </Section>
  );
}

function Limits() {
  return (
    <Section id={limits.id} kicker={limits.kicker} title={limits.title}>
      <ul className="how-limits try-card" data-reveal>
        {limits.items.map((item) => (
          <li key={item}>
            <Rich text={item} />
          </li>
        ))}
      </ul>
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{limits.refsLabel}</h3>
        <ul className="how-refs">
          {limits.refs.map((r) => (
            <li key={r.file}>
              <a href={`${limits.refBase}${r.file}`} rel="noopener">
                {r.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

export function HowApp() {
  const root = useReveals<HTMLElement>();
  return (
    <>
      <PageNav current="how" />
      {/* the class "try" gives the page the reading layout of the Try it page */}
      <main id="top" ref={root} className="try how">
        <Hero />
        <Toc />
        <Needs />
        <Parts />
        <Command />
        <Files />
        <Config />
        <Crawl />
        <OnePage />
        <Verdict />
        <Model />
        <Comparing />
        <Limits />
      </main>
      <footer className="try-foot">
        <div className="wrap">
          <p>{howFooter}</p>
        </div>
      </footer>
    </>
  );
}
