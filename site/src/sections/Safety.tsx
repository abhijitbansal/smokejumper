import { useEffect, useRef } from 'react';
import { Cmd } from '../components/Cmd';
import { Badge, Eyebrow, Headline } from '../components/Head';
import { safety, site } from '../content';
import { clamp, range } from '../lib/math';
import { useReveals, useScroll } from '../lib/hooks';
import { stagger } from '../lib/style';

/*
 * Signed-in safety: a drawn path with a rider. Pinned 420svh. Coordinates are 0..100 and the
 * SVG stretches to its box, so HTML labels sit at the same percentages.
 *  0.06-0.84  the route draws itself; the rider walks it
 *  each skipped path is stamped as the rider passes the place the route would have gone there
 */
/** The SVG is 100 wide and 100 * K tall, drawn undistorted; nodes are placed in percent of the box. */
const K = 1.2;
const ROUTE = `M28 ${5 * K} C 28 ${15 * K}, 66 ${12 * K}, 66 ${25 * K} S 30 ${35 * K}, 30 ${45 * K} S 66 ${55 * K}, 66 ${65 * K} S 40 ${85 * K}, 40 ${93 * K}`;
const WINDOW: [number, number] = [0.06, 0.84];

type Pt = { x: number; y: number };
const OK_NODES: Pt[] = [
  { x: 28, y: 5 },
  { x: 66, y: 25 },
  { x: 30, y: 45 },
  { x: 66, y: 65 },
];
const SKIP_NODES: Pt[] = [
  { x: 84, y: 11 },
  { x: 10, y: 34 },
  { x: 84, y: 54 },
];
/** Where along the route (0..1) the rider passes the place each skipped path hangs off. */
const SKIP_AT = [0.16, 0.42, 0.66];

export function Safety() {
  const more = useReveals<HTMLElement>();
  const path = useRef<SVGPathElement>(null);
  const links = useRef<(SVGLineElement | null)[]>([]);
  const rider = useRef<HTMLSpanElement>(null);
  const routeEl = useRef<HTMLDivElement>(null);
  const box = useRef({ w: 0, h: 0 });
  const okEls = useRef<(HTMLDivElement | null)[]>([]);
  const skipEls = useRef<(HTMLDivElement | null)[]>([]);
  const counter = useRef<HTMLSpanElement>(null);
  const captions = useRef<(HTMLDivElement | null)[]>([]);
  const geometry = useRef<{ len: number; okAt: number[] } | null>(null);
  const shown = useRef({ step: -1, skipped: -1 });

  // The route's pixel size, kept current so the rider can be placed with a transform.
  useEffect(() => {
    const el = routeEl.current;
    if (!el) return;
    const measure = () => {
      box.current = { w: el.clientWidth, h: el.clientHeight };
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure the route once: its length, where each node sits along it, and each link's start.
  useEffect(() => {
    const el = path.current;
    if (!el) return;
    const len = el.getTotalLength();
    const okAt = OK_NODES.map((n) => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i <= 240; i += 1) {
        const pt = el.getPointAtLength((len * i) / 240);
        const d = (pt.x - n.x) ** 2 + (pt.y - n.y * K) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i / 240;
        }
      }
      return best;
    });
    geometry.current = { len, okAt };
    SKIP_AT.forEach((t, i) => {
      const link = links.current[i];
      const node = SKIP_NODES[i];
      if (!link || !node) return;
      const pt = el.getPointAtLength(len * t);
      link.setAttribute('x1', pt.x.toFixed(2));
      link.setAttribute('y1', pt.y.toFixed(2));
      link.setAttribute('x2', String(node.x));
      link.setAttribute('y2', String(node.y * K));
      // The label goes on the side the link does not arrive from, so the dashes never cross it.
      const skipEl = skipEls.current[i];
      if (skipEl) skipEl.dataset.side = pt.y > node.y * K ? 'above' : 'below';
    });
  }, []);

  const stage = useScroll<HTMLElement>((p) => {
    const g = geometry.current;
    const el = path.current;
    if (!g || !el) return;
    const u = range(p, ...WINDOW);
    el.style.strokeDashoffset = String(1 - u);
    const pt = el.getPointAtLength(g.len * u);
    if (rider.current) {
      // transform, not left/top: moving it must not count as a layout shift
      const { w, h } = box.current;
      rider.current.style.transform = `translate3d(${(pt.x / 100) * w}px, ${(pt.y / (100 * K)) * h}px, 0)`;
    }
    okEls.current.forEach((n, i) => {
      if (n) n.dataset.on = u >= (g.okAt[i] ?? 0) - 0.005 ? '1' : '0';
    });
    let skipped = 0;
    SKIP_AT.forEach((t, i) => {
      const hit = u >= t;
      if (hit) skipped += 1;
      const node = skipEls.current[i];
      if (node) node.dataset.on = hit ? '1' : '0';
      const link = links.current[i];
      if (link) link.style.opacity = hit ? '1' : '0';
    });
    const step = clamp(Math.floor(range(p, 0.04, 0.96) * safety.steps.length), 0, safety.steps.length - 1);
    if (step !== shown.current.step) {
      shown.current.step = step;
      captions.current.forEach((c, i) => c && (c.dataset.on = i === step ? '1' : '0'));
    }
    if (skipped !== shown.current.skipped) {
      shown.current.skipped = skipped;
      if (counter.current) counter.current.textContent = String(skipped);
    }
  });

  return (
    <>
      <section ref={stage} id={safety.id} className="stage safety" aria-labelledby="safety-title">
        <div className="stage__pin safety__pin">
          <div className="safety__lead">
            <div className="row">
              <Eyebrow>{safety.kicker}</Eyebrow>
              <Badge>{site.badgeBefore}</Badge>
            </div>
            <Headline head={safety.title} id="safety-title" className="display display--sec" />
            <div className="bignum bignum--sm" aria-live="off">
              <span className="bignum__n" ref={counter}>
                0
              </span>
              <span className="bignum__l">{safety.counterLabel}</span>
            </div>
            <div className="captions">
              {safety.steps.map((s, i) => (
                <div
                  key={s.title}
                  className="caption"
                  data-on={i === 0 ? '1' : '0'}
                  ref={(n) => {
                    captions.current[i] = n;
                  }}
                >
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                  {'output' in s ? <code className="out">{s.output}</code> : null}
                </div>
              ))}
            </div>
          </div>

          <div ref={routeEl} className="route" aria-hidden="true">
            <svg viewBox={`0 0 100 ${100 * K}`} focusable="false">
              <path d={ROUTE} className="route__ghost" />
              {SKIP_NODES.map((_, i) => (
                <line
                  key={i}
                  className="route__link"
                  ref={(n) => {
                    links.current[i] = n;
                  }}
                />
              ))}
              <path ref={path} d={ROUTE} pathLength={1} className="route__line" strokeDasharray="1 1" strokeDashoffset="1" />
            </svg>
            {OK_NODES.map((n, i) => (
              <div
                key={safety.route.ok[i]}
                className={`node node--ok ${n.x > 50 ? 'node--l' : ''}`}
                style={{ left: `${n.x}%`, top: `${n.y}%` }}
                data-on="0"
                ref={(el) => {
                  okEls.current[i] = el;
                }}
              >
                <i />
                <code>{safety.route.ok[i]}</code>
              </div>
            ))}
            {SKIP_NODES.map((n, i) => (
              <div
                key={safety.route.skipped[i]}
                className="node node--skip"
                style={{ left: `${n.x}%`, top: `${n.y}%` }}
                data-on="0"
                data-side="above"
                ref={(el) => {
                  skipEls.current[i] = el;
                }}
              >
                <i />
                <span className="node__txt">
                  <code>{safety.route.skipped[i]}</code>
                  <small>{safety.route.skippedLabel}</small>
                </span>
              </div>
            ))}
            <span ref={rider} className="rider" />
          </div>
        </div>
      </section>

      <section ref={more} className="block safety__more" aria-label="Signed-in safety, in detail">
        <div className="wrap safety__grid">
          <div>
            <p className="lede" data-reveal>
              {safety.body}
            </p>
            <p className="label" data-reveal>
              {safety.wordsLabel}
            </p>
            <ul className="chips chips--hot" data-reveal style={stagger(1)}>
              {safety.words.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
          <div>
            <div data-reveal style={stagger(1)}>
              <Cmd line={safety.command} />
            </div>
            <p className="note" data-reveal style={stagger(2)}>
              {safety.limit}
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
