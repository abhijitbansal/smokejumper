import { Headline } from '../components/Head';
import { PageNav } from '../components/PageNav';
import { Lines, Rich, Section } from '../components/Prose';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';
import { Still } from '../scene/Still';
import { cliOnly, help, hero, privacy, prompts, steps, tryFooter } from '../try-content';

function Hero() {
  return (
    <header className="try-hero">
      <div className="try-hero__still" aria-hidden="true">
        <Still />
      </div>
      <div className="wrap try-hero__inner">
        <p className="eyebrow hero-in" style={stagger(0)}>
          {hero.kicker}
        </p>
        <Headline head={hero.title} as="h1" className="display display--hook hero-in" />
        <p className="lede hero-in" style={stagger(2)}>
          {hero.sub}
        </p>
        <ul className="chips hero-in" style={stagger(3)} aria-label="What you need">
          {hero.chips.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </div>
    </header>
  );
}

function Steps() {
  return (
    <Section id={steps.id} kicker={steps.kicker} title={steps.title}>
      <ol className="try-steps">
        {steps.items.map((s, i) => (
          <li key={s.title} className="try-step try-card" data-reveal style={stagger(i)}>
            <span className="try-step__n" aria-hidden="true">
              {i + 1}
            </span>
            <div className="try-step__body">
              <h3 className="try-card__title">{s.title}</h3>
              <p className="try-p">
                <Rich text={s.body} />
              </p>
              {s.lines ? <Lines lines={s.lines} /> : null}
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Prompts() {
  return (
    <Section id={prompts.id} kicker={prompts.kicker} title={prompts.title} body={prompts.lede}>
      <ol className="try-prompts">
        {prompts.items.map((p) => (
          <li key={p.say} className="try-card" data-reveal style={stagger(0)}>
            <h3 className="try-card__title">{p.part}</h3>
            <p className="try-p">
              <Rich text={p.what} />
            </p>
            <Lines lines={p.command ? [{ text: p.say }, { text: p.command }] : [{ text: p.say }]} say />
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Privacy() {
  return (
    <Section id={privacy.id} kicker={privacy.kicker} title={privacy.title}>
      <ul className="try-card try-points" data-reveal>
        {privacy.points.map((p) => (
          <li key={p.title}>
            <h3 className="try-card__title">{p.title}</h3>
            <p className="try-p">
              <Rich text={p.body} />
            </p>
          </li>
        ))}
      </ul>
      <More link={privacy.link} />
    </Section>
  );
}

function CliOnly() {
  return (
    <Section id={cliOnly.id} kicker={cliOnly.kicker} title={cliOnly.title} body={cliOnly.body}>
      <ol className="try-labelled try-card" data-reveal>
        {cliOnly.steps.map((s) => (
          <li key={s.label} className="step">
            <p className="label step__label">{s.label}</p>
            <Lines lines={s.lines} />
            {s.note ? (
              <p className="note">
                <Rich text={s.note} />
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      <More link={cliOnly.link} />
    </Section>
  );
}

function Help() {
  return (
    <Section id={help.id} kicker={help.kicker} title={help.title}>
      <ul className="try-help">
        {help.items.map((h, i) => (
          <li key={h.title} className="try-card" data-reveal style={stagger(i % 2)}>
            <h3 className="try-card__title">{h.title}</h3>
            <p className="try-p">
              <Rich text={h.body} />
            </p>
            {h.lines ? <Lines lines={h.lines} /> : null}
            <More link={h.link} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function More({ link }: { link: { label: string; href: string } }) {
  return (
    <p>
      <a className="btn btn--ghost btn--sm" href={link.href} rel="noopener">
        {link.label}
      </a>
    </p>
  );
}

export function TryApp() {
  const root = useReveals<HTMLElement>();
  return (
    <>
      <PageNav current="try" />
      <main id="top" ref={root} className="try">
        <Hero />
        <Steps />
        <Prompts />
        <Privacy />
        <CliOnly />
        <Help />
      </main>
      <footer className="try-foot">
        <div className="wrap">
          <p>{tryFooter}</p>
        </div>
      </footer>
    </>
  );
}
