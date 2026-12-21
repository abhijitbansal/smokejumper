import { Fragment, type ReactNode } from 'react';
import { Cmd } from '../components/Cmd';
import { Eyebrow, Headline } from '../components/Head';
import { SlashTable } from '../components/SlashTable';
import { TryNav } from '../components/TryNav';
import { slash, type Head } from '../content';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';
import { Still } from '../scene/Still';
import {
  cliOnly,
  commands,
  fallback,
  feedback,
  hero,
  laptop,
  prompts,
  remove,
  snags,
  steps,
  toc,
  tryFooter,
  type Line,
} from '../try-content';

/** Text with `code` spans: a backtick pair marks a file, a flag or a command inside a sentence. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} className="try-code">
            {part}
          </code>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function Lines({ lines, say = false }: { lines: readonly Line[]; say?: boolean }) {
  return (
    <div className="install__lines">
      {lines.map((l) => (
        <Cmd key={l.text} line={l.text} copy say={say} />
      ))}
    </div>
  );
}

/** A section: the eyebrow and headline on the left, the working part on the right (stacked on a phone). */
function Section({
  id,
  kicker,
  title,
  body,
  children,
}: {
  id: string;
  kicker: string;
  title: Head;
  body?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="block try-sec" aria-labelledby={`${id}-title`}>
      <div className="wrap try-sec__grid">
        <div className="try-sec__head">
          <div data-reveal>
            <Eyebrow>{kicker}</Eyebrow>
          </div>
          <div data-reveal style={stagger(1)}>
            <Headline head={title} id={`${id}-title`} className="display display--try" />
          </div>
          {body ? (
            <p className="try-p" data-reveal style={stagger(2)}>
              <Rich text={body} />
            </p>
          ) : null}
        </div>
        <div className="try-sec__body">{children}</div>
      </div>
    </section>
  );
}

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
        <p className="note hero-in" style={stagger(4)}>
          <Rich text={hero.versionNote} /> <a href={hero.versionLink.href} rel="noopener">{hero.versionLink.label}</a>.
        </p>
      </div>
    </header>
  );
}

function Toc() {
  return (
    <nav className="try-toc" aria-label={toc.label}>
      <div className="wrap">
        <p className="label try-toc__label">{toc.label}</p>
        <ul>
          {toc.items.map((t) => (
            <li key={t.id}>
              <a href={`#${t.id}`}>{t.label}</a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

function Laptop() {
  return (
    <section id={laptop.id} className="block try-sec try-laptop" aria-labelledby="laptop-title">
      <div className="wrap try-sec__grid">
        <div className="try-sec__head">
          <div data-reveal>
            <Eyebrow>{laptop.kicker}</Eyebrow>
          </div>
          <div data-reveal style={stagger(1)}>
            <Headline head={laptop.title} id="laptop-title" className="display display--try" />
          </div>
        </div>
        <ul className="try-points">
          {laptop.points.map((p, i) => (
            <li key={p.title} className="try-card" data-reveal style={stagger(i)}>
              <h3 className="try-card__title">{p.title}</h3>
              <p className="try-p">
                <Rich text={p.body} />
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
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
              {s.body ? (
                <p className="try-p">
                  <Rich text={s.body} />
                </p>
              ) : null}
              {s.lines ? <Lines lines={s.lines} /> : null}
              {s.note ? (
                <p className="note">
                  <Rich text={s.note} />
                </p>
              ) : null}
              {s.link ? (
                <p>
                  <a className="btn btn--ghost btn--sm" href={s.link.href}>
                    {s.link.label}
                  </a>
                </p>
              ) : null}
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
        {prompts.items.map((p, i) => (
          <li key={p.say} className="try-prompt try-card" data-reveal style={stagger(0)}>
            <div className="try-prompt__ask">
              <p className="path__tag">
                <span>{`Prompt ${i + 1}`}</span> {p.part}
              </p>
              <Lines lines={[{ text: p.say }]} say />
              {'command' in p && p.command ? (
                <>
                  <p className="label">{prompts.commandLabel}</p>
                  <Lines lines={[{ text: p.command }]} say />
                </>
              ) : null}
              <p className="try-p">
                <Rich text={p.what} />
              </p>
            </div>
            <div className="try-prompt__check">
              <p className="label">{prompts.checkLabel}</p>
              <ul className="try-check">
                {p.check.map((c) => (
                  <li key={c}>
                    <Rich text={c} />
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** The six commands: each with the job line of its file in commands/ and the prompt it stands for. */
function SlashCommands() {
  return (
    <Section id={commands.id} kicker={commands.kicker} title={commands.title} body={commands.body}>
      <ol className="try-labelled try-card" data-reveal>
        {commands.steps.map((s) => (
          <li key={s.label} className="step">
            <p className="label step__label">{s.label}</p>
            <Lines lines={s.lines} />
            <p className="note">
              <Rich text={s.note} />
            </p>
          </li>
        ))}
      </ol>
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{commands.listLabel}</h3>
        <ul className="try-slash">
          {slash.names.map((name) => {
            const at = prompts.items.findIndex((p) => 'command' in p && p.command?.startsWith(`/smokejumper-${name}`));
            return (
              <li key={name}>
                <Lines lines={[{ text: `/smokejumper-${name}` }]} say />
                <p className="try-p">{slash.jobs[name as keyof typeof slash.jobs]}</p>
                <p className="note">{at >= 0 ? commands.forPrompt(at + 1) : commands.noPrompt}</p>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{commands.tableLabel}</h3>
        <SlashTable />
        <p className="note">{slash.note}</p>
      </div>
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
    </Section>
  );
}

function Fallback() {
  return (
    <Section id={fallback.id} kicker={fallback.kicker} title={fallback.title} body={fallback.body}>
      <div className="try-card" data-reveal>
        <Lines lines={fallback.lines} />
        <p className="note">
          <Rich text={fallback.note} />
        </p>
      </div>
    </Section>
  );
}

function Snags() {
  return (
    <Section id={snags.id} kicker={snags.kicker} title={snags.title}>
      <ul className="try-snags">
        {snags.items.map((s, i) => (
          <li key={s.title} className="try-card" data-reveal style={stagger(i % 2)}>
            <h3 className="try-card__title">{s.title}</h3>
            <p className="try-p">
              <Rich text={s.body} />
            </p>
            {s.lines ? <Lines lines={s.lines} /> : null}
            {s.after ? (
              <p className="try-p">
                <Rich text={s.after} />
              </p>
            ) : null}
            {s.afterLines ? <Lines lines={s.afterLines} /> : null}
            {s.last ? (
              <p className="try-p">
                <Rich text={s.last} />
              </p>
            ) : null}
            {s.lastLines ? <Lines lines={s.lastLines} /> : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Remove() {
  return (
    <Section id={remove.id} kicker={remove.kicker} title={remove.title} body={remove.body}>
      <ol className="try-labelled try-card" data-reveal>
        {remove.steps.map((s) => (
          <li key={s.label} className="step">
            <p className="label step__label">{s.label}</p>
            {s.body ? (
              <p className="try-p">
                <Rich text={s.body} />
              </p>
            ) : null}
            {s.lines.length ? <Lines lines={s.lines} /> : null}
            {s.note ? (
              <p className="note">
                <Rich text={s.note} />
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="try-card" data-reveal>
        <h3 className="try-card__title">{remove.after.title}</h3>
        <p className="try-p">
          <Rich text={remove.after.body} />
        </p>
      </div>
    </Section>
  );
}

function Feedback() {
  return (
    <Section id={feedback.id} kicker={feedback.kicker} title={feedback.title} body={feedback.body}>
      <div className="try-card" data-reveal>
        <p>
          <a className="btn btn--solid" href={feedback.link.href} rel="noopener">
            {feedback.link.label}
          </a>
        </p>
        <p className="note">
          <Rich text={feedback.privacy} />
        </p>
      </div>
    </Section>
  );
}

export function TryApp() {
  const root = useReveals<HTMLElement>();
  return (
    <>
      <TryNav />
      <main id="top" ref={root} className="try">
        <Hero />
        <Toc />
        <Laptop />
        <Steps />
        <Prompts />
        <SlashCommands />
        <CliOnly />
        <Fallback />
        <Snags />
        <Remove />
        <Feedback />
      </main>
      <footer className="try-foot">
        <div className="wrap">
          <p>{tryFooter}</p>
        </div>
      </footer>
    </>
  );
}
