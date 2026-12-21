import type { CSSProperties } from 'react';
import { captures, type CaptureId } from '../content';

/**
 * A real screenshot or recording of the product, from site/public/captures/ (see site/CAPTURES.md).
 * The frame holds the ratio of the capture before the file loads, so nothing shifts. A video shows
 * its `poster` until it plays.
 */
export function Capture({ id, className = '' }: { id: CaptureId; className?: string }) {
  const c = captures[id];
  const style = { aspectRatio: String(c.ratio) } as CSSProperties;
  return (
    <figure className={`capture ${className}`} data-capture={id} style={style}>
      {c.kind === 'video' ? (
        <video className="capture__media" src={c.src} poster={c.poster} aria-label={c.alt} autoPlay muted loop playsInline />
      ) : (
        <img className="capture__media" src={c.src} alt={c.alt} loading="lazy" decoding="async" />
      )}
    </figure>
  );
}
