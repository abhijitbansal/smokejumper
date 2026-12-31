import { PageNav } from '../components/PageNav';
import { LabelledSteps, Lines, More, PageHero, Rich, Section, StepCards } from '../components/Prose';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';
import { cliOnly, help, hero, privacy, prompts, steps, tryFooter } from '../try-content';

function Steps() {
  return (
    <Section id={steps.id} kicker={steps.kicker} title={steps.title}>
      <StepCards items={steps.items} />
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
      <LabelledSteps items={cliOnly.steps} />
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

export function TryApp() {
  const root = useReveals<HTMLElement>();
  return (
    <>
      <PageNav current="try" />
      <main id="top" ref={root} className="try">
        <PageHero {...hero} chipsLabel="What you need" />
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
