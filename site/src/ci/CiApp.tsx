import { PageNav } from '../components/PageNav';
import { Exits, LabelledSteps, Lines, More, PageHero, Points, Rich, Section, StepCards } from '../components/Prose';
import { agent, byHand, ciFooter, ciHero, ciToc, result, settings } from '../ci-content';
import { useReveals } from '../lib/hooks';

function Toc() {
  return (
    <nav className="try-toc" aria-label={ciToc.label}>
      <div className="wrap">
        <p className="label try-toc__label">{ciToc.label}</p>
        <ul>
          {ciToc.items.map((t) => (
            <li key={t.id}>
              <a href={`#${t.id}`}>{t.label}</a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

function Agent() {
  return (
    <Section id={agent.id} kicker={agent.kicker} title={agent.title} body={agent.body}>
      <StepCards items={agent.steps} />
      <div className="try-card" data-reveal>
        <p className="try-p">{agent.later.label}</p>
        <Lines lines={agent.later.lines} say />
      </div>
    </Section>
  );
}

function ByHand() {
  return (
    <Section id={byHand.id} kicker={byHand.kicker} title={byHand.title} body={byHand.body}>
      <LabelledSteps items={byHand.steps} />
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">
          <Rich text={byHand.html.label} />
        </h3>
        <p className="try-p">
          <Rich text={byHand.html.body} />
        </p>
        <Lines lines={byHand.html.lines} />
      </div>
    </Section>
  );
}

function Settings() {
  return (
    <Section id={settings.id} kicker={settings.kicker} title={settings.title} body={settings.body} wide>
      <Points items={settings.cards} />
      <More link={settings.more} />
    </Section>
  );
}

function Result() {
  return (
    <Section id={result.id} kicker={result.kicker} title={result.title} body={result.body}>
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{result.exitsLabel}</h3>
        <Exits items={result.exits} />
        <p className="note">{result.cost}</p>
      </div>
      <More link={result.more} />
    </Section>
  );
}

export function CiApp() {
  const root = useReveals<HTMLElement>();
  return (
    <>
      <PageNav current="ci" />
      {/* the classes give the page the reading layout of Try it and the two columns of How it works */}
      <main id="top" ref={root} className="try how">
        <PageHero {...ciHero} />
        <Toc />
        <Agent />
        <ByHand />
        <Settings />
        <Result />
      </main>
      <footer className="try-foot">
        <div className="wrap">
          <p>{ciFooter}</p>
        </div>
      </footer>
    </>
  );
}
