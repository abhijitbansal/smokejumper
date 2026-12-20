import type { CSSProperties, ReactNode } from 'react';
import { captures, placeholder, specs, type CaptureId } from '../content';

/**
 * A place where a real screenshot or recording belongs. Today it draws a labelled
 * wireframe of what the capture shows. Setting `src` on the entry in content.ts swaps
 * in the real image or video: no markup changes, and the frame already holds its ratio,
 * so nothing shifts.
 */
export function Capture({ id, className = '' }: { id: CaptureId; className?: string }) {
  const c = captures[id];
  const style = { aspectRatio: String(c.ratio) } as CSSProperties;
  return (
    <figure className={`capture ${className}`} data-capture={id} data-live={c.src ? '1' : '0'} style={style}>
      {c.src ? (
        c.kind === 'video' ? (
          <video className="capture__media" src={c.src} aria-label={c.alt} autoPlay muted loop playsInline />
        ) : (
          <img className="capture__media" src={c.src} alt={c.alt} loading="lazy" decoding="async" />
        )
      ) : (
        <div className="capture__ph" role="img" aria-label={`${c.alt} (${placeholder.label.toLowerCase()})`}>
          <Wireframe id={id} />
          <span className="capture__tag">
            {placeholder.label}
            <b>{id}</b>
          </span>
        </div>
      )}
    </figure>
  );
}

const Bar = ({ w, hot }: { w: number; hot?: boolean }) => (
  <i className={`sk${hot ? ' sk--hot' : ''}`} style={{ width: `${w}%` }} />
);

function Chrome({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="wf">
      <div className="wf__bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <em>{title}</em>
      </div>
      <div className="wf__body" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

function Tabs({ active, tabs }: { active: string; tabs: string[] }) {
  return (
    <div className="wf__tabs">
      {tabs.map((t) => (
        <span key={t} data-active={t === active ? '1' : '0'}>
          {t}
        </span>
      ))}
    </div>
  );
}

const REPORT_TABS = ['Overview', 'Findings', 'Routes', 'Performance'];

function Wireframe({ id }: { id: CaptureId }) {
  switch (id) {
    case 'report-overview':
      return (
        <Chrome title="report.html">
          <Tabs active="Overview" tabs={REPORT_TABS} />
          <div className="wf__levels">
            {[
              ['Must fix', 'square'],
              ['Should fix', 'tri'],
              ['Worth a look', 'dot'],
              ['Ignored', 'dash'],
            ].map(([name, shape], i) => (
              <div key={name} className="wf__level">
                <span className={`glyph glyph--${shape}`} data-hot={i === 0 ? '1' : '0'} />
                <b>{name}</b>
                <Bar w={52 - i * 8} hot={i === 0} />
              </div>
            ))}
          </div>
        </Chrome>
      );
    case 'report-routes':
      return (
        <Chrome title="report.html">
          <Tabs active="Routes" tabs={REPORT_TABS} />
          <div className="wf__table">
            <div className="wf__row wf__row--head">
              <span>Route</span>
              <span>375</span>
              <span>768</span>
              <span>1440 px</span>
            </div>
            {[0, 1, 2, 3].map((r) => (
              <div key={r} className="wf__row">
                <Bar w={70 - r * 9} />
                <i className="mk" data-hot={r === 1 ? '1' : '0'} />
                <i className="mk" data-hot="0" />
                <i className="mk" data-hot="0" />
              </div>
            ))}
          </div>
        </Chrome>
      );
    case 'report-perf':
      return (
        <Chrome title="report.html">
          <Tabs active="Performance" tabs={REPORT_TABS} />
          <div className="wf__bars">
            <div className="wf__ticks">
              <span style={{ left: '41.6%' }}>5 s</span>
              <span style={{ left: '83.3%' }}>10 s</span>
            </div>
            {[34, 52, 88, 20].map((w, i) => (
              <div key={w} className="wf__barrow">
                <Bar w={w} hot={w > 83} />
                {i === 2 ? <u /> : null}
              </div>
            ))}
          </div>
        </Chrome>
      );
    case 'report-a11y':
      return (
        <Chrome title="report.html">
          <div className="wf__kv">
            {['impact', 'element', 'HTML', 'axe link'].map((k, i) => (
              <div key={k}>
                <b>{k}</b>
                <Bar w={i === 2 ? 78 : i === 3 ? 38 : 56} hot={i === 0} />
              </div>
            ))}
          </div>
        </Chrome>
      );
    case 'cli-run':
      return (
        <Chrome title="terminal">
          <div className="wf__term">
            <p className="t-strong">smokejumper 0.3.0</p>
            <Bar w={64} />
            <Bar w={44} />
            <p className="t-ok">✓ <Bar w={50} /></p>
            <p className="t-ok">✓ <Bar w={42} /></p>
            <p className="t-bad">✗ <Bar w={58} hot /></p>
            <p className="t-bar">████████░░░░░░░░</p>
          </div>
        </Chrome>
      );
    case 'cli-summary':
      return (
        <Chrome title="terminal">
          <div className="wf__term wf__term--box">
            <p className="t-strong">┌ summary ───────────────┐</p>
            <p>
              <span className="t-bad">Must fix</span> <Bar w={14} hot />
            </p>
            <p>
              <span>Should fix</span> <Bar w={14} />
            </p>
            <p>
              <span>Slowest pages</span> <Bar w={30} />
            </p>
            <p className="t-strong">└ report.html ────────────┘</p>
          </div>
        </Chrome>
      );
    case 'spec-legend':
      return (
        <Chrome title="smokejumper/specs.yaml">
          <div className="wf__code">
            {specs.sketch.map((l) => (
              <p key={l.text} data-tone={l.tone}>
                {l.text}
                {'mark' in l ? <span className="wf__mark"> {l.mark}</span> : null}
              </p>
            ))}
          </div>
        </Chrome>
      );
    case 'ai-review':
      return (
        <Chrome title="report.html">
          <div className="wf__kv">
            <div>
              <b>AI review (advisory)</b>
            </div>
            {['routes reviewed', 'routes left out', 'findings'].map((k, i) => (
              <div key={k}>
                <b>{k}</b>
                <Bar w={60 - i * 14} hot={i === 2} />
              </div>
            ))}
          </div>
        </Chrome>
      );
  }
}
