import type { ElementType } from 'react';
import type { Head as HeadContent } from '../content';

/** A headline with the one serif word. One word per headline: two and it stops being emphasis. */
export function Headline({
  head,
  as: Tag = 'h2',
  className,
  id,
}: {
  head: HeadContent;
  as?: ElementType;
  className?: string;
  id?: string;
}) {
  return (
    <Tag className={className} id={id}>
      {head.a}
      {head.em ? <em className="serif">{head.em}</em> : null}
      {head.b}
    </Tag>
  );
}

export function Badge({ children }: { children: string }) {
  return (
    <span className="badge">
      <span className="badge__dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Eyebrow({ children }: { children: string }) {
  return <p className="eyebrow">{children}</p>;
}
