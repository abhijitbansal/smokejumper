// The lines of a spec that were taken out and put in between two runs (D419), from `run.asked` of each. A reworded step is one line
// out and one in. A list of a spec holds at most 60 entries, so the line diff is small.
import { MAX_ASKED_TEXT_CHARS, type AskedSpec } from '@smokejumper/core';
import { COVERAGE_LINES_MAX, type SpecDiff, type SpecLine } from '@smokejumper/report';

type Part = SpecLine['part'];
type Flow = AskedSpec['flows'][number];

const line = (sign: SpecLine['sign'], part: Part, text: string, flow?: string): SpecLine => ({ sign, part, text, ...(flow === undefined ? {} : { flow }) });

/** The longest common subsequence of two lists, as the lengths from each pair of positions to the ends. */
function commonLengths(a: readonly string[], b: readonly string[]): number[][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number): number => (table[i] as number[])[j] as number;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) (table[i] as number[])[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  return table;
}

/** The entries of `a` that are out and of `b` that are in, in the order of the lists. */
function listLines(part: Part, a: readonly string[], b: readonly string[], flow?: string): SpecLine[] {
  const table = commonLengths(a, b);
  const at = (i: number, j: number): number => (table[i] as number[])[j] as number;
  const out: SpecLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1];
    else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) out.push(line('-', part, a[i++] as string, flow));
    else out.push(line('+', part, b[j++] as string, flow));
  }
  return out;
}

const one = (value: string | undefined): string[] => (value === undefined ? [] : [value]);

/** A flow that is only on one side is one line for itself and one for each of its steps and its expectation. */
function flowLines(then: Flow | undefined, now: Flow | undefined): SpecLine[] {
  const id = (then ?? now)?.id as string;
  const whole: SpecLine[] = then !== undefined && now !== undefined ? [] : [line(then === undefined ? '+' : '-', 'flow', id)];
  return [...whole, ...listLines('step', then?.steps ?? [], now?.steps ?? [], id), ...listLines('expect', one(then?.expect), one(now?.expect), id)];
}

function flowsLines(then: readonly Flow[], now: readonly Flow[]): SpecLine[] {
  const after = new Map(now.map((f) => [f.id, f] as const));
  const before = new Set(then.map((f) => f.id));
  return [...then.flatMap((f) => flowLines(f, after.get(f.id))), ...now.filter((f) => !before.has(f.id)).flatMap((f) => flowLines(undefined, f))];
}

const sizesOf = (spec: AskedSpec): string[] => [
  ...(spec.viewports?.map((width) => `${width} px`) ?? ['the sizes of the config']),
  ...(spec.colorSchemes?.map((scheme) => `${scheme} mode`) ?? []),
];

const budgetsOf = (spec: AskedSpec | undefined): string[] => Object.entries(spec?.budgets ?? {}).map(([key, value]) => `${key} ${value}`);

const ignoresOf = (spec: AskedSpec | undefined): string[] =>
  (spec?.ignores ?? []).map((i) => `${i.check}: ${i.pattern}${i.reason === undefined ? '' : ` (${i.reason})`}`);

/** The address, the sign-in and the duplicate counting; nothing for two specs of one digest, of which one report may hold none. */
function reachLines(then: AskedSpec, now: AskedSpec): SpecLine[] {
  if (then.digest === now.digest) return [];
  return [
    ...listLines('url', one(then.url), one(now.url)),
    ...listLines('auth', one(then.auth), one(now.auth)),
    ...listLines('crossOrigin', then.crossOrigin === true ? ['counted'] : [], now.crossOrigin === true ? ['counted'] : []),
  ];
}

/** What a report holds whole even for a spec it cut: its status, sizes, address, sign-in and budgets. */
function numberLines(then: AskedSpec | undefined, now: AskedSpec | undefined): { head: SpecLine[]; tail: SpecLine[] } {
  const both = then !== undefined && now !== undefined;
  return {
    head: both ? [...listLines('status', [then.status], [now.status]), ...listLines('size', sizesOf(then), sizesOf(now)), ...reachLines(then, now)] : [],
    tail: listLines('budget', budgetsOf(then), budgetsOf(now)),
  };
}

/** Whether a report may have cut a text of this spec, so that a change can be past the cut. */
function hasCutText(spec: AskedSpec | undefined): boolean {
  if (spec === undefined) return false;
  const texts = [
    ...spec.flows.flatMap((f) => [f.id, ...f.steps, f.expect ?? '']),
    ...spec.invariants,
    ...spec.ignores.flatMap((i) => [i.pattern, i.reason ?? '']),
    spec.url ?? '',
  ];
  return texts.some((text) => text.length > MAX_ASKED_TEXT_CHARS);
}

function linesOf(then: AskedSpec | undefined, now: AskedSpec | undefined): SpecLine[] {
  const { head, tail } = numberLines(then, now);
  if (then?.cut === true || now?.cut === true) return [...head, ...tail];
  return [
    ...head,
    ...flowsLines(then?.flows ?? [], now?.flows ?? []),
    ...listLines('invariant', then?.invariants ?? [], now?.invariants ?? []),
    ...listLines('ignore', ignoresOf(then), ignoresOf(now)),
    ...tail,
  ];
}

/** The diff of one spec: at least one side is given. `notStored`: the text changed where the reports cut it. */
export function specDiffOf(then: AskedSpec | undefined, now: AskedSpec | undefined): SpecDiff {
  const spec = (now ?? then) as AskedSpec;
  const all = linesOf(then, now);
  const change = then === undefined ? 'added' : now === undefined ? 'removed' : 'changed';
  const hidden = then?.cut === true || now?.cut === true || (change === 'changed' && all.length === 0 && (hasCutText(then) || hasCutText(now)));
  return {
    id: spec.id,
    route: spec.route,
    change,
    lines: all.slice(0, COVERAGE_LINES_MAX),
    more: Math.max(0, all.length - COVERAGE_LINES_MAX),
    ...(hidden ? { notStored: true as const } : {}),
  };
}
