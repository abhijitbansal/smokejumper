// The parts the reading pages (Try it, CI, How it works) share: the head, text with code spans, command rows, cards and a section.
import { Fragment, type ReactNode } from 'react';
import type { Head } from '../content';
import { stagger } from '../lib/style';
import { Cmd } from './Cmd';
import { Still } from '../scene/Still';
import { Eyebrow, Headline } from './Head';

/** A code span longer than this gets `try-code--long`: a page may let it break, where a short flag or path stays whole. */
const LONG_CODE = 24;

/** Text with `code` spans: a backtick pair marks a file, a flag or a command inside a sentence. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} className={part.length > LONG_CODE ? 'try-code try-code--long' : 'try-code'}>
            {part}
          </code>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function Lines({ lines, say = false }: { lines: readonly { text: string }[]; say?: boolean }) {
  return (
    <div className="install__lines">
      {lines.map((l) => (
        <Cmd key={l.text} line={l.text} copy say={say} />
      ))}
    </div>
  );
}

/**
 * A section: the eyebrow and headline on the left, the working part on the right (stacked on a phone). `wide` keeps
 * them stacked on every screen, for a diagram that needs the whole width.
 */
export function Section({
  id,
  kicker,
  title,
  body,
  wide = false,
  children,
}: {
  id: string;
  kicker: string;
  title: Head;
  body?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} className={`block try-sec${wide ? ' try-sec--wide' : ''}`} aria-labelledby={`${id}-title`}>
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

/** The head of a page: what it is, in a line, a sentence and a few facts, over the still picture of the scene. */
export function PageHero({ kicker, title, sub, chips, chipsLabel }: { kicker: string; title: Head; sub: string; chips: readonly string[]; chipsLabel: string }) {
  return (
    <header className="try-hero">
      <div className="try-hero__still" aria-hidden="true">
        <Still />
      </div>
      <div className="wrap try-hero__inner">
        <p className="eyebrow hero-in" style={stagger(0)}>
          {kicker}
        </p>
        <Headline head={title} as="h1" className="display display--hook hero-in" />
        <p className="lede hero-in" style={stagger(2)}>
          {sub}
        </p>
        <ul className="chips hero-in" style={stagger(3)} aria-label={chipsLabel}>
          {chips.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </div>
    </header>
  );
}

/** Numbered cards, one per step. */
export function StepCards({ items }: { items: readonly { title: string; body: string; lines?: readonly { text: string }[]; say?: boolean }[] }) {
  return (
    <ol className="try-steps">
      {items.map((s, i) => (
        <li key={s.title} className="try-step try-card" data-reveal style={stagger(i)}>
          <span className="try-step__n" aria-hidden="true">
            {i + 1}
          </span>
          <div className="try-step__body">
            <h3 className="try-card__title">{s.title}</h3>
            <p className="try-p">
              <Rich text={s.body} />
            </p>
            {s.lines ? <Lines lines={s.lines} say={s.say} /> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** One card with the commands of each step under its label. */
export function LabelledSteps({ items }: { items: readonly { label: string; lines: readonly { text: string }[]; note?: string }[] }) {
  return (
    <ol className="try-labelled try-card" data-reveal>
      {items.map((s) => (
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
  );
}

/** Cards with a name and a sentence, in one or two columns, with a piece of a config or commands under it. */
export function Points({ items }: { items: readonly { name: string; body: string; yaml?: readonly string[]; lines?: readonly string[] }[] }) {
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
          {p.lines ? <Lines lines={p.lines.map((text) => ({ text }))} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** The exit codes and what each one means. */
export function Exits({ items }: { items: readonly { code: string; body: string }[] }) {
  return (
    <dl className="how-exits">
      {items.map((e) => (
        <div key={e.code}>
          <dt>{e.code}</dt>
          <dd>
            <Rich text={e.body} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function More({ link }: { link: { label: string; href: string } }) {
  return (
    <p>
      <a className="btn btn--ghost btn--sm" href={link.href} rel="noopener">
        {link.label}
      </a>
    </p>
  );
}
