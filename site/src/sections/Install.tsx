import { useEffect, useRef } from 'react';
import { Cmd } from '../components/Cmd';
import { Eyebrow, Headline } from '../components/Head';
import { footer, install, site, type InstallStep } from '../content';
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

type PathContent = { tag: string; name: string; title: string; steps: readonly InstallStep[] };

/** One install path: a tag, a title and its steps. Commands copy; prompts are marked as what you say. */
function InstallPath({ path, titleId, delay }: { path: PathContent; titleId: string; delay: number }) {
  return (
    <section className="path" aria-labelledby={titleId} data-reveal style={stagger(delay)}>
      <p className="path__tag">
        <span>{path.tag}</span> {path.name}
      </p>
      <h3 id={titleId} className="path__title">
        {path.title}
      </h3>
      <ol className="path__steps">
        {path.steps.map((s) => (
          <li key={s.label} className="step">
            <p className="label step__label">{s.label}</p>
            {s.lines ? (
              <div className="install__lines">
                {s.lines.map((l) => (
                  <Cmd key={l} line={l} copy />
                ))}
              </div>
            ) : null}
            {s.prompts ? (
              <div className="install__lines">
                {s.prompts.map((p) => (
                  <Cmd key={p} line={p} copy say />
                ))}
              </div>
            ) : null}
            {s.note ? <p className="note">{s.note}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  );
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
        <p className="lede" data-reveal style={stagger(2)}>
          {install.lede}
        </p>
        <div className="paths">
          <InstallPath path={install.skill} titleId="install-skill" delay={1} />
          <InstallPath path={install.cli} titleId="install-cli" delay={2} />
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
