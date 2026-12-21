import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { captures, type Capture as CaptureData, type CaptureId } from '../content';
import { mayAutoplay, playLabel, REDUCED_MOTION_QUERY } from '../lib/motion';

/**
 * A real screenshot or recording of the product, from site/public/captures/ (see site/CAPTURES.md).
 * The frame holds the ratio of the capture before the file loads, so nothing shifts. A video shows
 * its `poster` until it plays. While a capture has no `src` yet, the frame is a text card (title and one
 * true line), so the page looks finished.
 */
export function Capture({ id, className = '' }: { id: CaptureId; className?: string }) {
  const c = captures[id];
  const style = { aspectRatio: String(c.ratio) } as CSSProperties;
  return (
    <figure className={`capture ${c.src ? '' : 'capture--card'} ${className}`} data-capture={id} style={style}>
      {!c.src ? <CardFrame c={c} /> : c.kind === 'video' ? <VideoFrame c={c} src={c.src} /> : <img className="capture__media" src={c.src} alt={c.alt} loading="lazy" decoding="async" />}
    </figure>
  );
}

/** The frame of a capture whose file is not there yet. */
function CardFrame({ c }: { c: CaptureData }) {
  return (
    <div className="capture__card">
      <p className="capture__title">{c.card?.title}</p>
      <p className="capture__caption">{c.card?.caption}</p>
    </div>
  );
}

/**
 * A looping recording. It never starts by itself under reduced motion and shows its poster, and under any setting a
 * button pauses and plays it (F15). It starts from an effect, not from an autoplay attribute, so a visitor with
 * the setting on never sees it move.
 */
function VideoFrame({ c, src }: { c: CaptureData; src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const sync = () => {
      if (mayAutoplay(query.matches)) void el.play().catch(() => undefined);
      else el.pause();
    };
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  const toggle = () => {
    const el = video.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };

  return (
    <>
      <video
        ref={video}
        className="capture__media"
        src={src}
        poster={c.poster}
        aria-label={c.alt}
        muted
        loop
        playsInline
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button type="button" className="capture__control" onClick={toggle}>
        {playLabel(playing, 'the recording')}
      </button>
    </>
  );
}
