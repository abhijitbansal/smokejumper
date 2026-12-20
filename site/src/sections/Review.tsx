import { useRef } from 'react';
import { Capture } from '../components/Capture';
import { Cmd } from '../components/Cmd';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { review } from '../content';
import { lerp, range, smoothstep } from '../lib/math';
import { useScroll } from '../lib/hooks';

/*
 * AI review. Pinned 330svh: a locked capture, one question, then the capture opens.
 *  0.00-0.34  step 1, the run ends; the capture is dim and out of focus
 *  0.30-0.70  the question card rises; the yes is pressed at 0.52-0.58
 *  0.62-1.00  step 3; the capture comes into focus
 */
const STEP_WINDOWS: [number, number, number, number][] = [
  [-1, 0, 0.28, 0.36],
  [0.3, 0.38, 0.62, 0.7],
  [0.64, 0.72, 2, 3],
];

export function Review() {
  const steps = useRef<(HTMLDivElement | null)[]>([]);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const frame = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const yes = useRef<HTMLSpanElement>(null);

  const stage = useScroll<HTMLElement>((p) => {
    STEP_WINDOWS.forEach(([a, b, c, d], i) => {
      const node = steps.current[i];
      const o = range(p, a, b) * (1 - range(p, c, d));
      if (node) {
        node.style.opacity = String(o);
        node.style.visibility = o < 0.01 ? 'hidden' : 'visible';
        node.style.transform = `translate3d(0, ${(1 - range(p, a, b)) * 3 - range(p, c, d) * 3}vh, 0)`;
      }
      const bar = bars.current[i];
      if (bar) bar.style.transform = `scaleX(${range(p, i / 3 + 0.01, (i + 1) / 3)})`;
    });
    const unlock = smoothstep(range(p, 0.66, 0.8));
    if (frame.current) {
      frame.current.style.filter = unlock >= 1 ? 'none' : `blur(${lerp(7, 0, unlock)}px) brightness(${lerp(0.55, 1, unlock)})`;
    }
    if (card.current) {
      const rise = smoothstep(range(p, 0.3, 0.4));
      const leave = smoothstep(range(p, 0.62, 0.7));
      card.current.style.opacity = String(rise * (1 - leave));
      card.current.style.visibility = rise * (1 - leave) < 0.01 ? 'hidden' : 'visible';
      card.current.style.transform = `translate3d(0, ${(1 - rise) * 6 - leave * 4}vh, 0) scale(${lerp(0.96, 1, rise)})`;
    }
    if (yes.current) yes.current.dataset.picked = p > 0.55 ? '1' : '0';
  });

  return (
    <section ref={stage} id={review.id} className="stage review" aria-labelledby="review-title">
      <div className="stage__pin review__pin">
        <div className="review__lead">
          <div className="row">
            <Eyebrow>{review.kicker}</Eyebrow>
            <Badge>{review.badge}</Badge>
          </div>
          <Headline head={review.title} id="review-title" className="display display--pin" />
          <p className="lede">{review.body}</p>
          <div className="review__steps">
            {review.steps.map((s, i) => (
              <div
                key={s.title}
                className="review__step"
                ref={(n) => {
                  steps.current[i] = n;
                }}
                style={{ opacity: i === 0 ? 1 : 0, visibility: i === 0 ? 'visible' : 'hidden' }}
              >
                <h3>{s.title}</h3>
                <p>{s.body}</p>
                <p className="aside">{s.aside}</p>
              </div>
            ))}
          </div>
          <div className="stepper" aria-hidden="true">
            {review.steps.map((s, i) => (
              <span key={s.title}>
                <span
                  ref={(n) => {
                    bars.current[i] = n;
                  }}
                />
              </span>
            ))}
          </div>
        </div>

        <div className="review__visual">
          <div ref={frame} className="review__frame" style={{ filter: 'blur(7px) brightness(0.55)' }}>
            <Capture id="ai-review" />
          </div>
          <div ref={card} className="ask" style={{ opacity: 0, visibility: 'hidden' }}>
            <p className="ask__q">{review.question.ask}</p>
            <div className="ask__btns" aria-hidden="true">
              <span ref={yes} className="ask__btn ask__btn--yes" data-picked="0">
                {review.question.yes}
              </span>
              <span className="ask__btn">{review.question.no}</span>
            </div>
            <p className="ask__note">{review.question.note}</p>
          </div>
          <div className="review__cmd">
            <span className="hud__label">{review.commandLabel}</span>
            <Cmd line={review.command} />
          </div>
        </div>
      </div>
    </section>
  );
}
