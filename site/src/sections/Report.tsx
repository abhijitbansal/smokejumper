import { useRef } from 'react';
import { Capture } from '../components/Capture';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { report, site } from '../content';
import { clamp, range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

const FOCUS = 0.6; // focus line, as a fraction of the viewport width

export function Report() {
  const legend = useReveals<HTMLElement>();
  const portEl = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLOListElement>(null);
  const cards = useRef<(HTMLLIElement | null)[]>([]);
  const bar = useRef<HTMLSpanElement>(null);
  const now = useRef<HTMLSpanElement>(null);

  const stage = useScroll<HTMLElement>((p) => {
    const t = track.current;
    const port = portEl.current;
    if (!t || !port) return;
    const vw = window.innerWidth;
    const k = range(p, 0.04, 0.96);
    // The port clips the cards at the intro's right edge, so they never slide under the caption.
    // Travel ends with the last card's right edge 6 percent of the width short of the screen edge.
    const travel = Math.max(0, t.scrollWidth - port.clientWidth + vw * 0.06);
    t.style.transform = `translate3d(${-k * travel}px, 0, 0)`;
    const rects = cards.current.map((c) => c?.getBoundingClientRect());
    let nearest = 0;
    let best = Infinity;
    rects.forEach((r, i) => {
      const c = cards.current[i];
      if (!r || !c) return;
      const off = (r.left + r.width / 2 - vw * FOCUS) / vw;
      const a = clamp(Math.abs(off) * 1.5);
      c.style.opacity = String(1 - a * 0.6);
      c.style.transform = `scale(${1 - a * 0.06})`;
      if (Math.abs(off) < best) {
        best = Math.abs(off);
        nearest = i;
      }
    });
    if (bar.current) bar.current.style.transform = `scaleX(${k})`;
    if (now.current) now.current.textContent = String(nearest + 1).padStart(2, '0');
  });

  return (
    <>
      <section ref={legend} id={report.id} className="block report__legend" aria-labelledby="report-title">
        <div className="wrap">
          <div className="row" data-reveal>
            <Eyebrow>{report.kicker}</Eyebrow>
            <Badge>{site.badgeBefore}</Badge>
          </div>
          <div data-reveal style={stagger(1)}>
            <Headline head={report.title} id="report-title" className="display display--sec" />
          </div>
          <p className="lede" data-reveal style={stagger(2)}>
            {report.body}
          </p>

          <p className="label" data-reveal>
            {report.levelsLabel}
          </p>
          <ul className="levels">
            {report.levels.map((l, i) => (
              <li key={l.name} data-reveal style={stagger(i)} data-level={i}>
                <span className={`glyph glyph--${['square', 'tri', 'dot', 'dash'][i]}`} aria-hidden="true" data-hot={i === 0 ? '1' : '0'} />
                <h3>{l.name}</h3>
                <p>{l.body}</p>
              </li>
            ))}
          </ul>

          <div className="anatomy">
            <div data-reveal>
              <p className="label">{report.anatomyLabel}</p>
              <ol className="steps4">
                {report.anatomy.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ol>
            </div>
            <div data-reveal style={stagger(1)}>
              <p className="label">{report.categoriesLabel}</p>
              <ul className="chips">
                {report.categories.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section ref={stage} className="stage reel" aria-label="The rebuilt report, tab by tab">
        <div className="stage__pin reel__pin">
          <div className="reel__intro">
            <p className="eyebrow">{report.intro}</p>
            <p className="reel__sub">{report.offline}</p>
            <p className="reel__count" aria-hidden="true">
              <span ref={now}>01</span> / {String(report.cards.length).padStart(2, '0')}
              <span className="bar">
                <span ref={bar} />
              </span>
            </p>
          </div>
          <div ref={portEl} className="reel__port">
            <ol ref={track} className="reel__track">
              {report.cards.map((c, i) => (
                <li
                  key={c.title}
                  className="reel__card"
                  ref={(n) => {
                    cards.current[i] = n;
                  }}
                >
                  <figure>
                    <Capture id={c.capture} />
                    <figcaption>
                      <h3>{c.title}</h3>
                      <p>{c.body}</p>
                    </figcaption>
                  </figure>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>
    </>
  );
}
