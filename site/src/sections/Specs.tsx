import { useRef } from 'react';
import { Capture } from '../components/Capture';
import { Cmd } from '../components/Cmd';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { site, specs } from '../content';
import { lerp, range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

export function Specs() {
  const root = useReveals<HTMLElement>();
  const tilt = useRef<HTMLDivElement>(null);
  const marks = useRef<(HTMLLIElement | null)[]>([]);
  const proposal = useRef<HTMLDivElement>(null);

  // The capture frame settles from a tilt as the block crosses the screen; the marks light in turn.
  const top = useScroll<HTMLDivElement>((p) => {
    const settle = range(p, 0.1, 0.55);
    if (tilt.current) {
      tilt.current.style.transform = `perspective(1400px) rotateY(${lerp(-13, 0, settle)}deg) rotateX(${lerp(5, 0, settle)}deg) translate3d(0, ${lerp(4, 0, settle)}vh, 0)`;
    }
    marks.current.forEach((m, i) => {
      if (!m) return;
      const state = range(p, 0.28 + i * 0.1, 0.36 + i * 0.1) > 0.5 ? 'on' : 'off';
      if (m.dataset.state !== state) m.dataset.state = state;
    });
  }, 'pass');

  const bottom = useScroll<HTMLDivElement>((p) => {
    const el = proposal.current;
    if (!el) return;
    const t = range(p, 0.22, 0.6);
    el.style.setProperty('--t', t.toFixed(4));
    el.dataset.stage = t > 0.9 ? 'wait' : t > 0.45 ? 'diff' : 'idle';
  }, 'pass');

  const r = specs.refresh;
  return (
    <section ref={root} id={specs.id} className="block specs" aria-labelledby="specs-title">
      <div className="wrap">
        <div ref={top} className="specs__top">
          <div className="specs__copy">
            <div className="row" data-reveal>
              <Eyebrow>{specs.kicker}</Eyebrow>
              <Badge>{site.badge}</Badge>
            </div>
            <div data-reveal style={stagger(1)}>
              <Headline head={specs.title} id="specs-title" className="display display--sec" />
            </div>
            <p className="lede" data-reveal style={stagger(2)}>
              {specs.body}
            </p>
            <ul className="marks">
              {specs.marks.map((m, i) => (
                <li
                  key={m.mark}
                  data-state="off"
                  ref={(n) => {
                    marks.current[i] = n;
                  }}
                >
                  <code>{m.mark}</code>
                  <span>{m.body}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="specs__visual">
            <div ref={tilt} className="specs__tilt">
              <Capture id="spec-legend" />
            </div>
            <p className="note">{specs.sketchLabel}</p>
          </div>
        </div>

        <p className="label" data-reveal>
          {specs.fieldsLabel}
        </p>
        <ul className="fields">
          {specs.fields.map((f, i) => (
            <li key={f.name} data-reveal style={stagger(i)}>
              <code>{f.name}</code>
              <span>{f.body}</span>
            </li>
          ))}
        </ul>

        <div ref={bottom} className="specs__refresh">
          <div className="specs__rcopy">
            <Eyebrow>{r.kicker}</Eyebrow>
            <Headline head={r.title} className="display display--sub" />
            <p className="lede" data-reveal>
              {r.body}
            </p>
            {r.commands.map((c) => (
              <div key={c.command} className="cmdrow" data-reveal>
                <span className="hud__label">{c.label}</span>
                <Cmd line={c.command} />
              </div>
            ))}
            <p className="note" data-reveal>
              {r.never}
            </p>
          </div>
          <div ref={proposal} className="proposal" data-stage="idle">
            <p className="proposal__head">
              <code>{r.proposal.spec}</code>
              <span>{r.proposal.status}</span>
            </p>
            <p className="proposal__line proposal__line--del">
              <b aria-hidden="true">-</b> <code>{r.proposal.before}</code>
            </p>
            <p className="proposal__line proposal__line--add">
              <b aria-hidden="true">+</b> <code>{r.proposal.after}</code>
              <small>{specs.marks[2]?.mark}</small>
            </p>
            <p className="proposal__wait">{r.proposal.waits}</p>
            <div className="ask__btns" aria-hidden="true">
              <span className="ask__btn">{r.proposal.accept}</span>
              <span className="ask__btn">{r.proposal.reject}</span>
            </div>
            <p className="ask__note">{r.proposal.note}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
