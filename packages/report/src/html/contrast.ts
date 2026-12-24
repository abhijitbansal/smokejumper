/** WCAG 2 contrast of two `#rrggbb` colours, and the nearest shade of a text colour that reaches a needed ratio. */

const COLOUR = /^#[0-9a-f]{6}$/i;
const STEPS = 255;

type Rgb = readonly [number, number, number];

export const isColour = (value: unknown): value is string => typeof value === 'string' && COLOUR.test(value);

const rgbOf = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
const hexOf = (rgb: Rgb): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / STEPS;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

export const isLighter = (colour: string, than: string): boolean => luminance(rgbOf(colour)) > luminance(rgbOf(than));

const distance = (a: Rgb, b: Rgb): number =>a.reduce((sum, c, i) => sum + (c - (b[i] as number)) ** 2, 0);

export interface Shade {
  colour: string;
  direction: 'darker' | 'lighter';
}

/**
 * The shade of `fg` closest to it that reaches `needed` against `bg`: `fg` is mixed with black and with white, a step at a
 * time, and the first of each that reaches it is compared. Null when neither black nor white gets there.
 */
export function shadeThatReaches(fg: string, bg: string, needed: number): Shade | null {
  const [from, behind] = [rgbOf(fg), rgbOf(bg)];
  const towards = (end: number, direction: Shade['direction']): { rgb: Rgb; direction: Shade['direction'] } | null => {
    for (let step = 1; step <= STEPS; step += 1) {
      const rgb = from.map((c) => Math.round(c + ((end - c) * step) / STEPS)) as unknown as Rgb;
      if (ratio(rgb, behind) >= needed) return { rgb, direction };
    }
    return null;
  };
  const found = [towards(0, 'darker'), towards(STEPS, 'lighter')].filter((shade) => shade !== null);
  const nearest = found.sort((a, b) => distance(from, a.rgb) - distance(from, b.rgb))[0];
  return nearest === undefined ? null : { colour: hexOf(nearest.rgb), direction: nearest.direction };
}
