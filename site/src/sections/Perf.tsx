import { useRef } from 'react';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { perf, site } from '../content';
import { range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

/*
 * Performance. Pinned 300svh: a page load counts up, and the bar changes at 5 s and 10 s.
 *  0.08-0.90  0 s to 12 s
 */
const WINDOW: [number, number] = [0.08, 0.9];

export function Perf() {
  const more = useReveals<HTMLElement>();
  const fill = useRef<HTMLSpanElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const state = useRef<HTMLParagraphElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const warnAt = perf.ticks[0]?.at ?? 5;
  const failAt = perf.ticks[1]?.at ?? 10;

  const stage = useScroll<HTMLElement>((p) => {
    const t = range(p, ...WINDOW) * perf.max;
    if (fill.current) fill.current.style.transform = `scaleX(${t / perf.max})`;
    if (clock.current) clock.current.textContent = t.toFixed(1);
    const s = t >= failAt ? 'fail' : t >= warnAt ? 'warn' : 'ok';
    if (s !== last.current) {
      last.current = s;
      if (root.current) root.current.dataset.state = s;
      if (state.current) state.current.textContent = perf.states[s];
    }
  });

  return (
    <>
      <section ref={stage} id={perf.id} className="stage perf" aria-labelledby="perf-title">
        <div className="stage__pin perf__pin">
          <div ref={root} className="perf__body" data-state="ok">
            <div className="row">
              <Eyebrow>{perf.kicker}</Eyebrow>
              <Badge>{site.badgeBefore}</Badge>
            </div>
            <Headline head={perf.title} id="perf-title" className="display display--sec" />
            <p className="lede">{perf.body}</p>

            <div className="meter" aria-hidden="true">
              <div className="meter__top">
                <span className="meter__label">{perf.axisLabel}</span>
                <span className="meter__clock">
                  <span ref={clock} className="meter__num">
                    0.0
                  </span>
                  <small> s</small>
                </span>
              </div>
              <div className="meter__track">
                <span ref={fill} className="meter__fill" />
                {perf.ticks.map((t) => (
                  <span key={t.at} className={`meter__tick meter__tick--${t.tone}`} style={{ left: `${(t.at / perf.max) * 100}%` }}>
                    <b>{t.at} s</b>
                    <em>{t.label}</em>
                  </span>
                ))}
              </div>
              <p ref={state} className="meter__state">
                {perf.states.ok}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section ref={more} className="block perf__more" aria-label="Slow rules and the change since the previous run">
        <div className="wrap perf__grid">
          <ul className="rules">
            {perf.rules.map((r, i) => (
              <li key={r.title} data-reveal style={stagger(i)}>
                <h3>{r.title}</h3>
                <p>{r.body}</p>
              </li>
            ))}
          </ul>
          <div className="change" data-reveal style={stagger(1)}>
            <h3>{perf.change.title}</h3>
            <p>{perf.change.body}</p>
            <div className="change__bars" aria-hidden="true">
              <div>
                <span>{perf.change.previous}</span>
                <i style={{ width: '46%' }} />
              </div>
              <div>
                <span>{perf.change.current}</span>
                <i className="change__now" style={{ width: '71%' }} />
              </div>
            </div>
            <p className="note">{perf.change.note}</p>
          </div>
        </div>
      </section>
    </>
  );
}
