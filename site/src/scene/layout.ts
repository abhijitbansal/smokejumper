/**
 * The thermal map: a field of parcels, one parcel per route. Each parcel holds three
 * plates, the page at 375, 768 and 1440 px wide (real aspect ratios). Shared by the
 * WebGL scene and the still poster, so the poster matches the first frame.
 */

export const COLS = 9;
export const ROWS = 10;
export const PITCH_X = 4.1;
export const PITCH_Z = 2.0;

export type PlateKind = 0 | 1 | 2; // 0 phone 375, 1 tablet 768, 2 desktop 1440

/** Plate footprint in world units: width along x, depth along z. */
export const PLATE: Record<PlateKind, { w: number; d: number; x: number }> = {
  0: { w: 0.46, d: 1.0, x: -1.58 },
  1: { w: 0.86, d: 1.15, x: -0.62 },
  2: { w: 1.7, d: 1.06, x: 0.96 },
};

export type Plate = { x: number; z: number; w: number; d: number; kind: PlateKind; seed: number };
export type Spot = { x: number; z: number; plate: number; u: number; v: number; heat: number };

/** Small deterministic generator, so the poster and the scene agree and builds are repeatable. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Parcels with a finding. The first is the hero: the camera lands on it. */
const HOT: { col: number; row: number; kind: PlateKind; u: number; v: number; heat: number }[] = [
  { col: 4, row: 6, kind: 0, u: 0.94, v: 0.5, heat: 1.6 },
  { col: 1, row: 2, kind: 2, u: 0.3, v: 0.62, heat: 1 },
  { col: 7, row: 3, kind: 1, u: 0.7, v: 0.35, heat: 0.9 },
  { col: 2, row: 7, kind: 2, u: 0.8, v: 0.4, heat: 0.8 },
  { col: 6, row: 8, kind: 0, u: 0.5, v: 0.7, heat: 0.95 },
  { col: 3, row: 1, kind: 1, u: 0.25, v: 0.5, heat: 0.7 },
  { col: 8, row: 5, kind: 2, u: 0.55, v: 0.55, heat: 0.85 },
  { col: 0, row: 5, kind: 0, u: 0.4, v: 0.3, heat: 0.75 },
  { col: 5, row: 0, kind: 2, u: 0.65, v: 0.5, heat: 0.7 },
];

export function buildField(): { plates: Plate[]; spots: Spot[] } {
  const rand = rng(20260.3);
  const plates: Plate[] = [];
  const spots: Spot[] = [];
  for (let row = 0; row < ROWS; row += 1) {
    for (let col = 0; col < COLS; col += 1) {
      const px = (col - (COLS - 1) / 2) * PITCH_X;
      const pz = (row - (ROWS - 1) / 2) * PITCH_Z;
      for (const kind of [0, 1, 2] as PlateKind[]) {
        const def = PLATE[kind];
        plates.push({ x: px + def.x, z: pz, w: def.w, d: def.d, kind, seed: rand() });
      }
      for (const h of HOT) {
        if (h.col !== col || h.row !== row) continue;
        const def = PLATE[h.kind];
        spots.push({
          x: px + def.x + (h.u - 0.5) * def.w,
          z: pz + (h.v - 0.5) * def.d,
          plate: plates.length - 3 + h.kind,
          u: h.u,
          v: h.v,
          heat: h.heat,
        });
      }
    }
  }
  return { plates, spots };
}

/** Camera key states along the drop. Position and target are interpolated along a curve. */
export const CAMERA_KEYS = [
  { pos: [7, 30, 21], target: [0, 0, -1.2] },
  { pos: [-4, 17, 16], target: [0.4, 0, 0.5] },
  { pos: [2, 9.5, 11], target: [-0.6, 0, 2.6] },
  { pos: [-0.6, 4.2, 6.9], target: [-1.3, 0, 3] },
  { pos: [-1.2, 1.8, 3.95], target: [-1.38, 0, 2.95] },
] as const;

/** The hero spot, in world space (CAMERA_KEYS ends above it). */
export function heroSpot(): Spot {
  const first = buildField().spots.find((s) => s.heat > 1.5);
  if (!first) throw new Error('layout: no hero spot');
  return first;
}
