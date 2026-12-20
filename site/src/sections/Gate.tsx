import { useRef } from 'react';
import { Cmd } from '../components/Cmd';
import { Eyebrow, Headline } from '../components/Head';
import { gate } from '../content';
import { easeOutCubic, range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

/*
 * The gate. Pinned 300svh: the eight checks are ticked off one by one as you scroll.
 *  0.08-0.90  the checks light in order; the rail fills
 */
const SPAN: [number, number] = [0.08, 0.9];

export function Gate() {
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  const rail = useRef<HTMLSpanElement>(null);
  const detail = useRef<HTMLParagraphElement>(null);
  const current = useRef(-1);
  const count = gate.checks.length;

  const stage = useScroll<HTMLElement>((p) => {
    const u = range(p, ...SPAN) * count;
    const active = Math.min(count - 1, Math.floor(u));
    rows.current.forEach((row, i) => {
      if (!row) return;
      const done = u >= i + 1;
      const state = done ? 'done' : i === active && u > 0 ? 'active' : 'idle';
      if (row.dataset.state !== state) row.dataset.state = state;
    });
    if (rail.current) rail.current.style.transform = `scaleY(${easeOutCubic(range(p, SPAN[0], SPAN[1]))})`;
    if (active !== current.current) {
      current.current = active;
      if (detail.current) detail.current.textContent = gate.checks[Math.max(0, active)]?.finds ?? '';
    }
  });
  const more = useReveals<HTMLElement>();

  return (
    <>
      <section ref={stage} id={gate.id} className="stage gate" aria-labelledby="gate-title">
        <div className="stage__pin gate__pin">
          <div className="gate__lead">
            <Eyebrow>{gate.kicker}</Eyebrow>
            <Headline head={gate.title} id="gate-title" className="display display--sec" />
            <p className="lede">{gate.body}</p>
            <div className="bignum" aria-label={`${gate.counter.value} ${gate.counter.label}`}>
              <span className="bignum__n">{gate.counter.value}</span>
              <span className="bignum__l">{gate.counter.label}</span>
            </div>
          </div>
          <div className="gate__list">
            <div className="gate__head" aria-hidden="true">
              <span>{gate.columns.check}</span>
              <span className="gate__finds">{gate.columns.finds}</span>
              <span>{gate.columns.gates}</span>
            </div>
            <span className="gate__rail" aria-hidden="true">
              <span ref={rail} />
            </span>
            <ol className="checks">
              {gate.checks.map((c, i) => (
                <li
                  key={c.id}
                  data-state="idle"
                  data-kind={c.kind}
                  ref={(n) => {
                    rows.current[i] = n;
                  }}
                >
                  <code className="check__id">{c.id}</code>
                  <span className="check__finds">{c.finds}</span>
                  <span className="check__gates">{c.gates}</span>
                </li>
              ))}
            </ol>
            <p ref={detail} className="gate__detail" aria-hidden="true" />
          </div>
        </div>
      </section>

      <section ref={more} className="block gate__more" aria-label="How to run it">
        <div className="wrap">
          <ul className="modes">
            {gate.modes.map((m, i) => (
              <li key={m.title} data-reveal style={stagger(i)}>
                <h3>{m.title}</h3>
                <p>{m.body}</p>
                <Cmd line={m.command} />
              </li>
            ))}
          </ul>
          <ul className="facts">
            {gate.facts.map((f, i) => (
              <li key={f.title} data-reveal style={stagger(i)}>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}
