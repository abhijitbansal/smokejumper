import { Eyebrow, Headline } from '../components/Head';
import { tested } from '../content';
import { useReveals } from '../lib/hooks';
import { stagger } from '../lib/style';

/* Tested on public sites: the same sites before and after, the two scores, the sites, the kinds of problems found, the method and its limits. */
export function Tested() {
  const root = useReveals<HTMLElement>();
  return (
    <section ref={root} id={tested.id} className="block tested" aria-labelledby="tested-title">
      <div className="wrap">
        <Eyebrow>{tested.kicker}</Eyebrow>
        <Headline head={tested.title} id="tested-title" className="display display--sec" />
        <p className="lede">{tested.body}</p>

        <p className="label">{tested.sameLabel}</p>
        <ul className="tested__same">
          {tested.same.map((x, i) => (
            <li key={x.from} data-reveal style={stagger(i)}>
              <p className="tested__score">
                <span className="tested__from">{x.from}</span> <small>to</small> {x.to}
              </p>
              <p>{x.body}</p>
            </li>
          ))}
        </ul>

        <p className="label">{tested.roundsLabel}</p>
        <ul className="tested__rounds">
          {tested.rounds.map((r, i) => (
            <li key={r.version} data-reveal style={stagger(i)}>
              <p className="since">{r.version}</p>
              <p className="tested__score">
                {r.score}
                <small> of 100</small>
              </p>
              <p>{r.note}</p>
              <ul className="tested__sites" aria-label={`Sites tested with ${r.version}`}>
                {r.sites.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>

        <p className="label">{tested.foundLabel}</p>
        <ul className="modes tested__found">
          {tested.found.map((f, i) => (
            <li key={f.title} data-reveal style={stagger(i)}>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </li>
          ))}
        </ul>

        <p className="label">{tested.howLabel}</p>
        <ul className="facts tested__how">
          {tested.how.map((h, i) => (
            <li key={h.title} data-reveal style={stagger(i)}>
              <h3>{h.title}</h3>
              <p>{h.body}</p>
            </li>
          ))}
        </ul>
        <p className="note tested__limits">{tested.limits}</p>
      </div>
    </section>
  );
}
