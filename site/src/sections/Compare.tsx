import { useMemo, useRef } from 'react';
import { Capture } from '../components/Capture';
import { Cmd } from '../components/Cmd';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { compare, site } from '../content';
import { easeOutCubic, lerp, range, smoothstep } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

/*
 * Compare and history: pinned 370svh, then the three parts of 0.4.0.
 *  0.04-0.58  five lines, one per page, draw across the chart: the runs over time
 *  0.52-0.70  a shaded band slides over the right third: this run. Dashed lines mark each page's own median
 *  0.72-0.90  the question lands: slower since Tuesday, or just noisy?
 * The chart is an illustration and says so.
 */
const LINES = 5;
const POINTS = 26;
const NOW_AT = 66; // percent of the chart width where this run's band starts

type Line = { d: string; median: number };

/** Deterministic wobble, so the chart is the same on every build. The median is of the points before this run. */
function lineFor(i: number): Line {
  let s = 7919 * (i + 3);
  const rnd = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  const base = 18 + i * 15;
  const drift = (i % 2 === 0 ? 1 : -1) * (6 + rnd() * 9);
  let d = '';
  const before: number[] = [];
  for (let k = 0; k < POINTS; k += 1) {
    const x = (k / (POINTS - 1)) * 100;
    const y = base + (k / (POINTS - 1)) * drift + (rnd() - 0.5) * 7;
    d += `${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)} `;
    if (x < NOW_AT) before.push(y);
  }
  before.sort((a, b) => a - b);
  const mid = Math.floor(before.length / 2);
  const median = before.length % 2 === 1 ? (before[mid] ?? 0) : ((before[mid - 1] ?? 0) + (before[mid] ?? 0)) / 2;
  return { d: d.trim(), median };
}

const parts = compare.parts;

export function Compare() {
  const more = useReveals<HTMLElement>();
  const svg = useRef<SVGSVGElement>(null);
  const now = useRef<HTMLDivElement>(null);
  const hook = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => Array.from({ length: LINES }, (_, i) => lineFor(i)), []);

  const stage = useScroll<HTMLElement>((p) => {
    // the lines are revealed left to right; a clip, not a dash, so the strokes keep their width at any box shape
    if (svg.current) {
      const k = easeOutCubic(range(p, 0.04, 0.58));
      svg.current.style.clipPath = `inset(0 ${((1 - k) * 100).toFixed(2)}% 0 0)`;
    }
    if (now.current) {
      const k = smoothstep(range(p, 0.52, 0.7));
      now.current.style.transform = `translate3d(${lerp(105, 0, k)}%, 0, 0)`;
    }
    if (hook.current) {
      const k = easeOutCubic(range(p, 0.72, 0.9));
      hook.current.style.opacity = String(k);
      hook.current.style.transform = `translate3d(0, ${(1 - k) * 4}vh, 0)`;
    }
  });

  return (
    <>
      <section ref={stage} id={compare.id} className="stage compare" aria-labelledby="compare-title">
        <div className="stage__pin compare__pin">
          <div className="compare__head">
            <div className="row">
              <Eyebrow>{compare.kicker}</Eyebrow>
              <Badge>{site.badge}</Badge>
            </div>
            <Headline head={compare.title} id="compare-title" className="display display--sec" />
          </div>
          <div className="chart" aria-hidden="true">
            <svg ref={svg} viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false" style={{ clipPath: 'inset(0 100% 0 0)' }}>
              {[25, 50, 75].map((y) => (
                <line key={y} x1="0" x2="100" y1={y} y2={y} className="chart__grid" vectorEffect="non-scaling-stroke" />
              ))}
              {lines.map((l, i) => (
                <line key={`m${i}`} x1="0" x2={NOW_AT} y1={l.median} y2={l.median} className={`chart__median chart__median--${i}`} vectorEffect="non-scaling-stroke" />
              ))}
              {lines.map((l, i) => (
                <path key={i} d={l.d} className={`chart__line chart__line--${i}`} vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            <div className="now" ref={now} style={{ left: `${NOW_AT}%`, transform: 'translate3d(105%, 0, 0)' }}>
              <span>{compare.chart.now}</span>
            </div>
            <ul className="chart__key">
              {compare.chart.key.map((k) => (
                <li key={k}>{k}</li>
              ))}
            </ul>
            <p className="chart__note">{compare.chart.note}</p>
          </div>
          <div ref={hook} className="hook" style={{ opacity: 0 }}>
            <Headline head={compare.hook} as="p" className="display display--hook" />
            <p className="lede">{compare.hookBody}</p>
          </div>
        </div>
      </section>

      <section ref={more} className="block compare__more" aria-label={parts.label}>
        <div className="wrap">
          <p className="lede" data-reveal>
            {compare.body}
          </p>
          <div className="parts">
            <article className="part" aria-labelledby="part-compare" data-reveal>
              <div className="part__text">
                <p className="since">{parts.compare.since}</p>
                <h3 id="part-compare">{parts.compare.title}</h3>
                <p>{parts.compare.lead}</p>
                <p className="label part__label">{parts.compare.outcomesLabel}</p>
                <ul className="outcomes">
                  {parts.compare.outcomes.map((o) => (
                    <li key={o.name}>
                      <b>{o.name}</b>
                      <span>{o.body}</span>
                    </li>
                  ))}
                </ul>
                <p>{parts.compare.fixed}</p>
                <p className="note">{parts.compare.sample}</p>
              </div>
              <div className="part__frames">
                <Capture id="report-compare" />
                <Capture id="cli-compare" />
                <p className="label part__label">{parts.compare.commandsLabel}</p>
                <div className="install__lines">
                  {parts.compare.lines.map((l) => (
                    <Cmd key={l} line={l} copy />
                  ))}
                </div>
                <p className="note">{parts.compare.terminal}</p>
              </div>
            </article>

            <article className="part" aria-labelledby="part-history" data-reveal>
              <div className="part__text">
                <p className="since">{parts.history.since}</p>
                <h3 id="part-history">{parts.history.title}</h3>
                <p>{parts.history.lead}</p>
                <p>{parts.history.trend}</p>
              </div>
              <div className="part__frames">
                <p className="label part__label">{parts.history.commandsLabel}</p>
                <div className="install__lines">
                  {parts.history.lines.map((l) => (
                    <Cmd key={l} line={l} copy />
                  ))}
                </div>
              </div>
            </article>

            <article className="part" aria-labelledby="part-setup" data-reveal>
              <div className="part__text">
                <p className="since">{parts.setup.since}</p>
                <h3 id="part-setup">{parts.setup.title}</h3>
                <p>{parts.setup.lead}</p>
                <p>{parts.setup.stored}</p>
                <p className="note">{parts.setup.secrets}</p>
              </div>
              <div className="part__frames" style={stagger(1)}>
                <Capture id="report-setup" />
              </div>
            </article>

            <article className="part" aria-labelledby="part-ignore" data-reveal>
              <div className="part__text">
                <p className="since">{parts.ignore.since}</p>
                <h3 id="part-ignore">{parts.ignore.title}</h3>
                <p>{parts.ignore.lead}</p>
                <p>{parts.ignore.exclude}</p>
                <p>{parts.ignore.send}</p>
              </div>
              <div className="part__frames" style={stagger(1)}>
                <Capture id="report-ignore" />
                <p className="label part__label">{parts.ignore.commandsLabel}</p>
                <div className="install__lines">
                  {parts.ignore.lines.map((l) => (
                    <Cmd key={l} line={l} copy />
                  ))}
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>
    </>
  );
}
