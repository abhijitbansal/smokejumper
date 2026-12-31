import { useRef } from 'react';
import { Capture } from '../components/Capture';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { cli, site } from '../content';
import { lerp, range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

export function Cli() {
  const root = useReveals<HTMLElement>();
  const frames = useRef<(HTMLDivElement | null)[]>([]);
  const typed = useRef<HTMLParagraphElement>(null);

  // Two frames rise at their own rates, so the terminal reads as layers; the path is typed in.
  const stage = useScroll<HTMLDivElement>((p) => {
    frames.current.forEach((f, i) => {
      if (!f) return;
      const k = range(p, 0.05 + i * 0.08, 0.6 + i * 0.08);
      f.style.transform = `translate3d(0, ${lerp(10 + i * 6, 0, k)}vh, 0) scale(${lerp(0.94, 1, k)})`;
    });
    if (typed.current) {
      const text = cli.log.path;
      typed.current.textContent = text.slice(0, Math.round(range(p, 0.45, 0.7) * text.length));
    }
  }, 'pass');

  return (
    <section ref={root} id={cli.id} className="block cli" aria-labelledby="cli-title">
      <div className="wrap">
        <div className="row" data-reveal>
          <Eyebrow>{cli.kicker}</Eyebrow>
          <Badge>{site.badgeBefore}</Badge>
        </div>
        <div data-reveal style={stagger(1)}>
          <Headline head={cli.title} id="cli-title" className="display display--sec" />
        </div>
        <p className="lede" data-reveal style={stagger(2)}>
          {cli.body}
        </p>

        <div ref={stage} className="cli__frames">
          {cli.parts.map((part, i) => (
            <figure key={part.title} className="cli__part">
              <div
                className="cli__rise"
                ref={(n) => {
                  frames.current[i] = n;
                }}
              >
                <Capture id={part.capture} />
              </div>
              <figcaption data-reveal style={stagger(i)}>
                <h3>{part.title}</h3>
                <p>{part.body}</p>
              </figcaption>
            </figure>
          ))}
        </div>
        <p className="note note--agents" data-reveal>
          {cli.agents}
        </p>
        <p className="note note--hints" data-reveal>
          <span className="since">{cli.hints.since}</span> {cli.hints.body}
        </p>

        <div className="cli__more">
          <div className="logbox" data-reveal>
            <h3>{cli.log.title}</h3>
            <p className="logbox__path">
              <span className="visually-hidden">{cli.log.path}</span>
              <span aria-hidden="true">
                <span ref={typed}>{cli.log.path}</span>
                <i className="caret" />
              </span>
            </p>
            <p>{cli.log.body}</p>
          </div>
          <div className="prov" data-reveal style={stagger(1)}>
            <h3>{cli.provenance.title}</h3>
            <ul>
              {cli.provenance.chips.map((c) => (
                <li key={c.name}>
                  <b>{c.name}</b>
                  <span>{c.body}</span>
                </li>
              ))}
            </ul>
            <p className="note">{cli.provenance.note}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
