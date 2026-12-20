import { useEffect, useRef } from 'react';
import { Cmd } from '../components/Cmd';
import { Eyebrow, Headline } from '../components/Head';
import { footer, install, site } from '../content';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';

/** Sizes the wordmark so it runs edge to edge: measured at a probe size, then scaled to its container. */
function useFitText() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const PROBE = 100;
    const fit = () => {
      el.style.fontSize = `${PROBE}px`;
      const cs = getComputedStyle(parent);
      const available = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const natural = el.offsetWidth;
      if (natural > 0) el.style.fontSize = `${(PROBE * available) / natural}px`;
    };
    fit();
    void document.fonts?.ready.then(fit);
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);
  return ref;
}

export function Install() {
  const root = useReveals<HTMLElement>();
  const mark = useFitText();
  return (
    <section ref={root} id={install.id} className="block install" aria-labelledby="install-title">
      <div className="wrap">
        <div data-reveal>
          <Eyebrow>{install.kicker}</Eyebrow>
        </div>
        <div data-reveal style={stagger(1)}>
          <Headline head={install.title} id="install-title" className="display display--sec" />
        </div>
        <div className="install__lines" data-reveal style={stagger(2)}>
          {install.lines.map((l) => (
            <Cmd key={l} line={l} copy />
          ))}
        </div>
        <p className="label" data-reveal>
          {install.thenLabel}
        </p>
        <div className="install__lines" data-reveal style={stagger(1)}>
          {install.then.map((l) => (
            <Cmd key={l} line={l} copy />
          ))}
        </div>
        <p className="note" data-reveal>
          {install.needs}
        </p>
        <p data-reveal>
          <a className="btn btn--solid" href={site.repo} rel="noopener">
            {install.repoLabel}
          </a>
        </p>
      </div>
      <footer className="foot">
        <div className="foot__mark" aria-hidden="true">
          <span ref={mark} className="foot__word">
            {install.wordmark}
          </span>
        </div>
        <p>
          {footer.line} <a href={site.repo}>{site.repo}</a>
        </p>
      </footer>
    </section>
  );
}
