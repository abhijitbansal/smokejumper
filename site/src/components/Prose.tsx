// The parts the two reading pages (Try it, How it works) share: text with code spans, command rows and a section.
import { Fragment, type ReactNode } from 'react';
import type { Head } from '../content';
import { stagger } from '../lib/style';
import { Cmd } from './Cmd';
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
