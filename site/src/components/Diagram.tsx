// Diagrams drawn from plain data, as HTML: real text that stacks on a narrow screen, with no library and no image.
// Each has a visible caption, and the drawn ones have the same content as an ordered list in a <details>.
import type { CSSProperties } from 'react';
import { selfWord, textAlternative, treeColumns, type FlowData, type FlowNode, type SequenceData, type TreeData } from '../how-content';
import { Rich } from './Prose';

const vars = (values: Record<string, number>) => values as CSSProperties;

function Alternative({ label, items }: { label: string; items: readonly string[] }) {
  return (
    <details className="alt">
      <summary>{label}</summary>
      <ol>
        {items.map((item, i) => (
          <li key={i}>
            <Rich text={item} />
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Actors across the top, one row for each arrow. Narrow: each row says who talks to whom. */
export function Sequence({ data }: { data: SequenceData }) {
  const n = data.actors.length;
  const at = (id: string) => data.actors.findIndex((a) => a.id === id);
  const name = (id: string) => data.actors[at(id)]?.name ?? id;
  const who = (from: string, to: string) => (from === to ? `${name(from)}, ${selfWord}` : `${name(from)} \u2192 ${name(to)}`);

  return (
    <figure className="diagram try-card" data-reveal>
      <figcaption className="diagram__caption">{data.caption}</figcaption>
      <div className="seq" aria-hidden="true">
        <div className="seq__inner" style={vars({ '--n': n })}>
          <div className="seq__actors">
            {data.actors.map((a) => (
              <span key={a.id}>{a.name}</span>
            ))}
          </div>
          <div className="seq__body">
            {data.actors.map((a, i) => (
              <span key={a.id} className="seq__life" style={vars({ '--i': i })} />
            ))}
            <ol className="seq__steps">
              {data.steps.map((s, i) => {
                const from = at(s.from);
                const to = at(s.to);
                const self = from === to;
                // a note of one actor takes its own column and the ones beside it, so it is not a thin tower of words
                const first = self ? Math.min(Math.max(from - 1, 0), n - 3) : Math.min(from, to);
                const span = self ? 3 : Math.abs(to - from) + 1;
                const kind = self ? 'self' : to > from ? 'right' : 'left';
                return (
                  <li key={i} className="seq__row">
                    <div className={`seq__msg seq__msg--${kind}`} style={vars({ '--first': first + 1, '--span': span, '--at': from - first })}>
                      <span className="seq__who">{who(s.from, s.to)}</span>
                      <span className="seq__text">{s.text}</span>
                      <span className="seq__arrow" />
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </div>
      <Alternative label={textAlternative.steps} items={data.steps.map((s) => `${who(s.from, s.to)}: ${s.text}`)} />
    </figure>
  );
}

/**
 * One box. A box of a lane says inside itself why it is there (`via`), since its lane has one arrow for all of its
 * boxes; a box below another one (`then`) has an arrow of its own, with the words on it.
 */
function Node({ node, below = false }: { node: FlowNode; below?: boolean }) {
  return (
    <div className="flow__cell">
      {below ? <div className="flow__link">{node.via ? <span>{node.via}</span> : null}</div> : null}
      <div className={`flow__box${node.optional ? ' flow__box--optional' : ''}`}>
        {!below && node.via ? <p className="flow__via">{node.via}</p> : null}
        <p className="flow__title">{node.title}</p>
        {node.body ? (
          <p className="flow__body">
            <Rich text={node.body} />
          </p>
        ) : null}
        {node.items ? (
          <ul className="flow__items">
            {node.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : null}
      </div>
      {node.then ? <Node node={node.then} below /> : null}
    </div>
  );
}

const nodeText = (node: FlowNode): string[] => [
  `${node.title}${node.via ? ` (${node.via})` : ''}: ${[node.body, node.items?.join('; ')].filter(Boolean).join(' ')}`,
  ...(node.then ? nodeText(node.then) : []),
];

/** Boxes in lanes from top to bottom. The boxes of one lane sit side by side, or stack on a narrow screen. */
export function Flow({ data }: { data: FlowData }) {
  return (
    <figure className="diagram try-card" data-reveal>
      <figcaption className="diagram__caption">{data.caption}</figcaption>
      <div className="flow" aria-hidden="true">
        {data.lanes.map((lane, i) => (
          <div key={i} className="flow__step">
            {i > 0 ? <div className="flow__link" /> : null}
            <div className="flow__lane">
              {lane.map((node) => (
                <Node key={node.title} node={node} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <Alternative label={textAlternative.boxes} items={data.lanes.flatMap((lane) => lane.flatMap(nodeText))} />
    </figure>
  );
}

/** A folder tree as a list: it is its own text alternative. */
export function Tree({ data }: { data: TreeData }) {
  return (
    <figure className="diagram try-card" data-reveal>
      <figcaption className="diagram__caption">{data.caption}</figcaption>
      <ul className="tree">
        {data.rows.map((row) => (
          <li key={`${row.depth}-${row.name}`} className="tree__row" style={vars({ '--depth': row.depth })}>
            <code className="tree__name">{row.name}</code>
            <span className="tree__what">
              <Rich text={row.what} />
              {row.by || row.keep ? (
                <span className="tree__tags">
                  {row.by ? <span>{`${treeColumns.by}: ${row.by}`}</span> : null}
                  {row.keep ? <span>{`${treeColumns.keep}: ${row.keep}`}</span> : null}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
