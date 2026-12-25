import { logNav } from '../changelog-content';
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Headline } from '../components/Head';
import { drop, hero } from '../content';
import { drive, onFrame, scrollToTarget } from '../lib/engine';
import { easeOutCubic, lerp, pinProgress, prefersReducedMotion, range } from '../lib/math';
import { Still } from './Still';
import type { Thermal } from './thermal';

/*
 * The one big scroll moment: the drop. 560svh, one pinned stage.
 *
 *  0.00-0.10  title holds; the whole field lies far below
 *  0.10-0.50  the scan beam sweeps the map; every plate it passes is checked
 *  0.17-0.47  "Every page. Four screens."
 *  0.46-0.64  heat: the findings light up
 *  0.47-0.73  "Code decides."
 *  0.78-0.96  the locator ring closes on the one hot spot
 *  0.76-1.00  "Cut off at 375 px."; the camera is over the phone plate
 */
const BEAT_WINDOWS: [number, number, number, number][] = [
  [0.17, 0.25, 0.4, 0.47],
  [0.47, 0.54, 0.67, 0.73],
  [0.76, 0.84, 2, 3],
];
const HERO_OUT: [number, number] = [0.1, 0.18];

const windowOpacity = (p: number, [a, b, c, d]: [number, number, number, number]) => range(p, a, b) * (1 - range(p, c, d));

type Mode = 'pending' | 'webgl' | 'still';

export function Drop() {
  const stage = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const heroEl = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLDivElement>(null);
  const beatEls = useRef<(HTMLDivElement | null)[]>([]);
  const chipEls = useRef<(HTMLSpanElement | null)[]>([]);
  const modelEl = useRef<HTMLDivElement>(null);
  const exitEl = useRef<HTMLDivElement>(null);
  const exitValue = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<Mode>('pending');

  // Beats and readouts: arithmetic on progress, written straight to the elements.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    return drive(el, (p) => {
      const out = easeOutCubic(range(p, ...HERO_OUT));
      if (heroEl.current) {
        heroEl.current.style.opacity = String(1 - out);
        heroEl.current.style.transform = `translate3d(0, ${-out * 6}vh, 0)`;
        heroEl.current.style.pointerEvents = out > 0.6 ? 'none' : '';
      }
      if (hint.current) hint.current.style.opacity = String(1 - range(p, 0.01, 0.06));
      BEAT_WINDOWS.forEach((w, i) => {
        const node = beatEls.current[i];
        if (!node) return;
        const o = windowOpacity(p, w);
        node.style.opacity = String(o);
        node.style.transform = `translate3d(0, ${(1 - easeOutCubic(range(p, w[0], w[1]))) * 5 - range(p, w[2], w[3]) * 4}vh, 0)`;
        node.style.visibility = o < 0.01 ? 'hidden' : 'visible';
      });
      chipEls.current.forEach((chip, i) => {
        if (!chip) return;
        const on = range(p, 0.17 + i * 0.08, 0.2 + i * 0.08);
        chip.style.opacity = String(lerp(0.4, 1, on));
        chip.dataset.on = on > 0.5 ? '1' : '0';
      });
      if (modelEl.current) modelEl.current.style.opacity = String(lerp(0.4, 1, range(p, 0.47, 0.54)));
      if (exitEl.current) exitEl.current.style.opacity = String(lerp(0.4, 1, range(p, 0.76, 0.84)));
      if (exitValue.current) exitValue.current.textContent = p > 0.8 ? '1' : '\u2013';
    });
  }, []);

  // The WebGL scene, run from the page's one loop. Falls back to the still poster.
  useEffect(() => {
    const el = stage.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const forceStill = new URLSearchParams(window.location.search).has('still');
    const reduced = prefersReducedMotion();
    let cancelled = false;
    let cleanup = () => {};

    const start = async () => {
      if (forceStill) {
        setMode('still');
        return;
      }
      let live: Thermal;
      try {
        // three.js loads after first paint, as its own chunk; the still poster is already on screen.
        const { createThermal } = await import('./thermal');
        if (cancelled) return;
        live = createThermal({ canvas: cv, reduced });
      } catch {
        if (!cancelled) setMode('still');
        return;
      }
      setMode('webgl');
      let last = -1;
      let drawn = false;
      const stopFrame = onFrame((time) => {
        const { p, rect, vh } = pinProgress(el);
        if (rect.bottom < -50 || rect.top > vh + 50) return;
        const moved = Math.abs(p - last) > 0.00002;
        if (moved) {
          last = p;
          live.setProgress(p);
        }
        if (!moved && reduced && drawn) return; // nothing changes without scrolling
        live.render(reduced ? 2.6 : time / 1000);
        if (!drawn) {
          drawn = true;
          // on the canvas, not the section: React owns the section's className
          cv.classList.add('is-live');
        }
      });
      const ro = new ResizeObserver(() => {
        live.resize();
        last = -1;
      });
      if (cv.parentElement) ro.observe(cv.parentElement);
      const lost = (e: Event) => {
        e.preventDefault();
        cv.classList.remove('is-live');
        setMode('still');
      };
      cv.addEventListener('webglcontextlost', lost);
      cleanup = () => {
        stopFrame();
        ro.disconnect();
        cv.removeEventListener('webglcontextlost', lost);
        cv.classList.remove('is-live');
        live.dispose();
      };
    };
    void start();
    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  return (
    <section ref={stage} id="drop" className={`stage drop is-${mode}`} aria-label={drop.ariaLabel}>
      <div className="stage__pin">
        <Still />
        <canvas ref={canvas} className="drop__canvas" role="img" aria-label={drop.stillAlt} />
        <div className="drop__veil" aria-hidden="true" />

        <div ref={heroEl} className="drop__hero">
          <p className="eyebrow hero-in" style={{ '--i': 0 } as CSSProperties}>
            {hero.kicker}
            <a className="drop__log" href={logNav.href}>
              {logNav.whatsNew}
            </a>
          </p>
          <Headline head={hero.title} as="h1" className="display hero-in" />
          <p className="lede hero-in" style={{ '--i': 2 } as CSSProperties}>
            {hero.sub}
          </p>
          <div className="actions hero-in" style={{ '--i': 3 } as CSSProperties}>
            <a className="btn btn--solid" href={hero.primary.href} onClick={(e) => go(e, hero.primary.href)}>
              {hero.primary.label}
            </a>
            <a className="btn btn--ghost" href={hero.secondary.href} onClick={(e) => go(e, hero.secondary.href)}>
              {hero.secondary.label}
            </a>
          </div>
        </div>

        {drop.beats.map((beat, i) => (
          <div
            key={beat.id}
            ref={(n) => {
              beatEls.current[i] = n;
            }}
            className="drop__beat"
            style={{ opacity: 0, visibility: 'hidden' }}
          >
            <p className="eyebrow">{beat.kicker}</p>
            <Headline head={beat.title} className="display display--beat" />
            <p className="lede">{beat.body}</p>
          </div>
        ))}

        <div className="hud" aria-hidden="true">
          <div className="hud__group">
            <span className="hud__label">{drop.hud.widthsLabel}</span>
            <span className="hud__chips">
              {drop.hud.widths.map((w, i) => (
                <span
                  key={w}
                  className="hud__chip"
                  data-on="0"
                  ref={(n) => {
                    chipEls.current[i] = n;
                  }}
                >
                  {w}
                </span>
              ))}
            </span>
          </div>
          <div className="hud__group" ref={modelEl} style={{ opacity: 0.4 }}>
            <span className="hud__label">{drop.hud.modelLabel}</span>
            <span className="hud__value">{drop.hud.modelValue}</span>
          </div>
          <div className="hud__group" ref={exitEl} style={{ opacity: 0.4 }}>
            <span className="hud__label">{drop.hud.exitLabel}</span>
            <span className="hud__value" ref={exitValue}>
              {'\u2013'}
            </span>
          </div>
        </div>
        <p className="drop__sample" aria-hidden="true">
          {drop.hud.sample}
        </p>
        <div ref={hint} className="drop__hint" aria-hidden="true">
          <span className="drop__hint-line" />
        </div>
      </div>
    </section>
  );
}

function go(e: MouseEvent, hash: string) {
  e.preventDefault();
  scrollToTarget(hash);
}
