import { useMemo, useRef } from 'react';
import { Eyebrow, Headline } from '../components/Head';
import { next } from '../content';
import { easeOutCubic, lerp, range, smoothstep } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

/*
 * Coming in 0.4.0: the cliffhanger. Pinned 360svh.
 *  0.04-0.58  five lines, one per route, draw across the chart
 *  0.52-0.70  a strip of fire-line tape slides over the right third; the lines go under it
 *  0.72-0.90  the question lands: slower since Tuesday, or just noisy?
 */
const LINES = 5;
const POINTS = 26;
const SEAL_AT = 66; // percent of the chart width where the tape starts

/** Deterministic wobble, so the chart is the same on every build. */
function lineFor(i: number): string {
  let s = 7919 * (i + 3);
  const rnd = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  const base = 18 + i * 15;
  const drift = (i % 2 === 0 ? 1 : -1) * (6 + rnd() * 9);
  let d = '';
  for (let k = 0; k < POINTS; k += 1) {
    const x = (k / (POINTS - 1)) * 100;
    const y = base + (k / (POINTS - 1)) * drift + (rnd() - 0.5) * 7;
    d += `${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)} `;
  }
  return d.trim();
}

export function Next() {
  const more = useReveals<HTMLElement>();
  const svg = useRef<SVGSVGElement>(null);
  const seal = useRef<HTMLDivElement>(null);
  const hook = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => Array.from({ length: LINES }, (_, i) => lineFor(i)), []);

  const stage = useScroll<HTMLElement>((p) => {
    // the lines are revealed left to right; a clip, not a dash, so the strokes keep their width at any box shape
    if (svg.current) {
      const k = easeOutCubic(range(p, 0.04, 0.58));
      svg.current.style.clipPath = `inset(0 ${((1 - k) * 100).toFixed(2)}% 0 0)`;
    }
    if (seal.current) {
      const k = smoothstep(range(p, 0.52, 0.7));
      seal.current.style.transform = `translate3d(${lerp(105, 0, k)}%, 0, 0)`;
    }
    if (hook.current) {
      const k = easeOutCubic(range(p, 0.72, 0.9));
      hook.current.style.opacity = String(k);
      hook.current.style.transform = `translate3d(0, ${(1 - k) * 4}vh, 0)`;
    }
  });

  return (
    <>
      <section ref={stage} id={next.id} className="stage next" aria-labelledby="next-title">
        <div className="stage__pin next__pin">
          <div className="next__head">
            <Eyebrow>{next.kicker}</Eyebrow>
            <Headline head={next.title} id="next-title" className="display display--sec" />
          </div>
          <div className="chart" aria-hidden="true">
            <svg ref={svg} viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false" style={{ clipPath: 'inset(0 100% 0 0)' }}>
              {[25, 50, 75].map((y) => (
                <line key={y} x1="0" x2="100" y1={y} y2={y} className="chart__grid" vectorEffect="non-scaling-stroke" />
              ))}
              {lines.map((d, i) => (
                <path key={i} d={d} className={`chart__line chart__line--${i}`} vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            <div className="seal" ref={seal} style={{ left: `${SEAL_AT}%`, transform: 'translate3d(105%, 0, 0)' }}>
              <span>0.4.0</span>
            </div>
            <p className="chart__note">{next.chartNote}</p>
          </div>
          <div ref={hook} className="hook" style={{ opacity: 0 }}>
            <Headline head={next.hook} as="p" className="display display--hook" />
            <p className="lede">{next.hookBody}</p>
          </div>
        </div>
      </section>

      <section ref={more} className="block next__more" aria-label="What is planned for 0.4.0">
        <div className="wrap next__grid">
          <p className="lede" data-reveal>
            {next.body}
          </p>
          <ul className="plan">
            {next.items.map((t, i) => (
              <li key={t} data-reveal style={stagger(i)}>
                {t}
              </li>
            ))}
          </ul>
          <p className="sealed" data-reveal style={stagger(3)}>
            {next.sealed}
          </p>
        </div>
      </section>
    </>
  );
}
