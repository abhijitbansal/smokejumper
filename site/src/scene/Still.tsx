import { useMemo } from 'react';
import { CAMERA_KEYS, buildField } from './layout';

const W = 1600;
const H = 900;
const FOV = 38;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The first camera of the drop, as a projection function. Same numbers as the WebGL scene. */
function makeProjector() {
  const key = CAMERA_KEYS[0];
  const pos = [...key.pos] as V3;
  const f = norm(sub([...key.target] as V3, pos));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const t = Math.tan((FOV * Math.PI) / 360);
  return (p: V3): { x: number; y: number; depth: number } => {
    const v = sub(p, pos);
    const zc = dot(v, f);
    return {
      x: W / 2 + (dot(v, r) / zc / t) * (H / 2),
      y: H / 2 - (dot(v, u) / zc / t) * (H / 2),
      depth: zc,
    };
  };
}

/** The poster: the thermal map as a still, always under the canvas. Covers no WebGL, reduced motion and the load. */
export function Still() {
  const { quads, glows } = useMemo(() => {
    const project = makeProjector();
    const { plates, spots } = buildField();
    const quads = plates
      .map((p) => {
        const c = [
          project([p.x - p.w / 2, 0.04, p.z - p.d / 2]),
          project([p.x + p.w / 2, 0.04, p.z - p.d / 2]),
          project([p.x + p.w / 2, 0.04, p.z + p.d / 2]),
          project([p.x - p.w / 2, 0.04, p.z + p.d / 2]),
        ];
        const depth = ((c[0]?.depth ?? 0) + (c[2]?.depth ?? 0)) / 2;
        return { d: c.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' '), depth };
      })
      .sort((a, b) => b.depth - a.depth);
    const glows = spots.map((s) => {
      const c = project([s.x, 0.05, s.z]);
      const edge = project([s.x + 0.6, 0.05, s.z]);
      return { x: c.x, y: c.y, r: Math.max(6, Math.abs(edge.x - c.x)) * (s.heat > 1.5 ? 1.5 : 1), hero: s.heat > 1.5 };
    });
    return { quads, glows };
  }, []);

  return (
    <svg className="still" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="still-heat">
          <stop offset="0" stopColor="#fff3e0" />
          <stop offset="0.22" stopColor="#ffc857" stopOpacity="0.95" />
          <stop offset="0.5" stopColor="#ff7f61" stopOpacity="0.55" />
          <stop offset="0.8" stopColor="#b02a74" stopOpacity="0.22" />
          <stop offset="1" stopColor="#b02a74" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="still-fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0b0715" stopOpacity="0.95" />
          <stop offset="0.45" stopColor="#0b0715" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width={W} height={H} fill="#0b0715" />
      {quads.map((q, i) => (
        <polygon key={i} points={q.d} fill="#0d0a1f" stroke="#4b4096" strokeWidth="1.1" strokeOpacity={Math.min(0.9, Math.max(0.25, 1.35 - q.depth / 40))} />
      ))}
      {/* the hot spots show only when the poster stands in for the 3D scene (see .still__glows) */}
      <g className="still__glows">
        {glows.map((g, i) => (
          <circle key={i} cx={g.x} cy={g.y} r={g.r * 2.6} fill="url(#still-heat)" opacity={g.hero ? 1 : 0.8} />
        ))}
      </g>
      <rect width={W} height={H} fill="url(#still-fade)" />
    </svg>
  );
}
