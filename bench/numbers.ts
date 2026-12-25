/** Numbers as the first scripts of this benchmark wrote them: an exact half goes to the even digit. */

export function fixed(value: number, digits: number): string {
  if (!Number.isFinite(value)) throw new Error(`${value} is not a number to print`);
  let text = value.toFixed(digits);
  // `toFixed` takes the exact value too, but sends a half away from 0. A half has at most digits + 1 binary places.
  const scaled = Math.abs(value) * 10 ** digits;
  if (Number.isInteger(value * 2 ** (digits + 1)) && scaled % 1 === 0.5) {
    const down = Math.floor(scaled);
    text = ((Math.sign(value) * (down % 2 === 0 ? down : down + 1)) / 10 ** digits).toFixed(digits);
  }
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}

export const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

export function mean(values: readonly number[]): number {
  if (values.length === 0) throw new Error('no value to take a mean of');
  return sum(values) / values.length;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('no value to take a median of');
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : mean(sorted.slice(middle - 1, middle + 1));
}

const MOST_SITES = 20;

/**
 * The exact sign-flip test, two-sided: if a build made no difference, each site's difference could as well have the other
 * sign. The share of all ways to set the signs whose mean is at least as far from 0 as the measured one.
 */
export function signFlip(differences: readonly number[]): number {
  if (differences.length > MOST_SITES) throw new Error(`${differences.length} sites are too many for the exact test (at most ${MOST_SITES})`);
  const measured = Math.abs(mean(differences));
  const ways = 2 ** differences.length;
  let asFar = 0;
  for (let signs = 0; signs < ways; signs += 1) {
    const flipped = differences.map((d, i) => ((signs >> i) & 1 ? -d : d));
    if (Math.abs(mean(flipped)) >= measured - 1e-9) asFar += 1;
  }
  return asFar / ways;
}
