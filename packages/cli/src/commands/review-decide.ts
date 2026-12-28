/**
 * What the agent that reviews decided about the findings of the answer files (D532): which are one problem (`same`) and
 * which are not reported (`leaveOut`): one that is wrong, or one that repeats another (D555). A reader sees that two
 * findings mean one thing where a rule cannot, so the tool carries the decision out and says so; by itself it joins no
 * more than before. Pure.
 */
import { reviewFindingSchema, type Report, type ReviewAnswer, type ReviewFinding } from '@smokejumper/core';
import { alone, asOne, otherPages, pagesSaid } from './review-join';
import type { Placed } from './review-repeats';
import { instructionOf, listed, MAX_DETAIL, sentence, SEVERITY_RANK } from './review-repeats';
import { isVisualAnswerName } from './review-visual';

export interface DecidedJoin {
  /** the finding that stands for the group */
  into: ReviewFinding;
  members: Placed[];
  /** the file that says so */
  by: string;
  /** the words of the others did not fit: the first stands with every page */
  isShortened: boolean;
}

/** `of`: the name of a finding of the files, or the id of a finding of the code checks. */
export type LeftOut = Placed & ({ kind: 'wrong'; checked: string } | { kind: 'repeat'; of: string });

export interface Decided {
  joins: DecidedJoin[];
  leftOut: LeftOut[];
}

/** The findings of one file that are left, each with its place in the file as written; `leads` stand for a group. */
export interface DecidedFile {
  name: string;
  findings: ReviewFinding[];
  places: number[];
  leads: ReadonlySet<number>;
}

interface AnswerFile {
  file: string;
  answer: ReviewAnswer;
}

/** Where a reference points: the place of the file among the files, and of the finding in it. */
interface Target {
  at: number;
  index: number;
}

const keyOf = ({ at, index }: Target): string => `${at}#${index}`;

/** Every reference of the answers looked up, with what is wrong with them. */
function lookUp(files: readonly AnswerFile[]): { find: (ref: string) => Target | string; targetOf: (path: string, ref: string, by: string) => Target | undefined; errors: string[] } {
  const errors: string[] = [];
  const taken = new Set<string>();
  const sizes = files.map((f) => `${f.file} ${f.answer.findings.length}`).join(', ');
  /** the finding a name means, or why it means none */
  const find = (ref: string): Target | string => {
    const cut = ref.lastIndexOf('#');
    const named = files.flatMap((f, at) => (f.file === ref.slice(0, cut) ? [at] : []));
    if (named.length > 1) return `could be of ${named.length} files with this name; rename one`;
    const [at] = named;
    const index = Number(ref.slice(cut + 1));
    if (at === undefined || files[at]?.answer.findings[index] === undefined) return `is no finding of these files (${sizes}; the first finding of a file is #0)`;
    return { at, index };
  };
  /** as `find`, for a finding that is decided about: once */
  const targetOf = (path: string, ref: string, by: string): Target | undefined => {
    const say = (text: string): undefined => void errors.push(`${by}: ${path}: ${JSON.stringify(ref)} ${text}`);
    const target = find(ref);
    if (typeof target === 'string') return say(target);
    if (taken.has(keyOf(target))) return say('is named a second time; name a finding once');
    taken.add(keyOf(target));
    return target;
  };
  return { find, targetOf, errors };
}

/** The width of a joined finding: none when its members were seen at all of the run, else the first one's, and the detail names them. */
function withWidths(finding: ReviewFinding, members: readonly ReviewFinding[], widths: readonly number[]): ReviewFinding {
  if (finding.viewport === undefined || members.every((f) => f.viewport === finding.viewport)) return finding;
  const at = new Set(members.flatMap((f) => (f.viewport === undefined ? widths : [f.viewport])));
  if (widths.every((w) => at.has(w))) {
    const { viewport: _one, ...everywhere } = finding;
    return everywhere;
  }
  const said = ` Seen at ${listed([...at].sort((x, y) => x - y))} px.`;
  const own = [...sentence(finding.detail)];
  const room = MAX_DETAIL - said.length;
  return { ...finding, detail: `${own.length <= room ? own.join('') : `${own.slice(0, room - 1).join('')}…`}${said}` };
}

const topSeverity = (members: readonly ReviewFinding[]): ReviewFinding['severity'] =>
  members.map((f) => f.severity).reduce((top, severity) => (SEVERITY_RANK[severity] > SEVERITY_RANK[top] ? severity : top));

/** The members as one finding: the first leads, with the highest level of all, the pages of all and the widths of all. */
function folded(members: readonly ReviewFinding[], widths: readonly number[]): { finding: ReviewFinding; isShortened: boolean } {
  const [first, ...others] = members as [ReviewFinding, ...ReviewFinding[]];
  const instruction = instructionOf(members);
  const lead = { ...first, severity: topSeverity(members), ...(instruction === undefined ? {} : { instruction }) };
  const whole = asOne([lead, ...others]);
  if (whole !== undefined) return { finding: withWidths(whole, members, widths), isShortened: false };
  const pages = otherPages(members);
  return { finding: withWidths(pages.length === 0 ? lead : alone({ ...lead, alsoOn: pages }), members, widths), isShortened: true };
}

/** The repeated finding with the level, the pages and the widths of its repeats, and none of their words. */
function withRepeats(finding: ReviewFinding, repeats: readonly ReviewFinding[], widths: readonly number[]): ReviewFinding {
  const members = [finding, ...repeats];
  const severity = topSeverity(members);
  const instruction = instructionOf(members);
  const raised = severity === finding.severity && instruction === finding.instruction ? finding : { ...finding, severity, ...(instruction === undefined ? {} : { instruction }) };
  const pages = otherPages(members);
  const more = pages.filter((route) => finding.alsoOn?.includes(route) !== true);
  if (more.length === 0) return withWidths(raised, members, widths);
  const said = { ...raised, alsoOn: pages, detail: `${sentence(raised.detail)} Also on: ${pagesSaid(more)}.` };
  return withWidths(reviewFindingSchema.safeParse(said).success ? said : alone({ ...raised, alsoOn: pages }), members, widths);
}

/** An entry of `leaveOut` that says a finding repeats another. */
interface Repeat {
  target: Target;
  of: string;
  by: string;
  path: string;
}

/** What `same` and `leaveOut` of the files name, before the repeats are followed. */
interface Named {
  joins: DecidedJoin[];
  leftOut: LeftOut[];
  /** by `keyOf`: the finding that leads each group of `same`, and the lead of each of its members */
  leads: Map<string, ReviewFinding>;
  leadOf: Map<string, Target>;
  /** by `keyOf`: what is in no list of findings any more, and those of `leaveOut` that are repeats */
  gone: Set<string>;
  repeats: Map<string, Repeat>;
}

/** Reads the decisions of one file into `named`. */
function readDecisions({ file: by, answer }: AnswerFile, files: readonly AnswerFile[], widths: readonly number[], targetOf: ReturnType<typeof lookUp>['targetOf'], named: Named): void {
  const findingAt = ({ at, index }: Target): ReviewFinding => files[at]?.answer.findings[index] as ReviewFinding;
  const placed = (target: Target): Placed => ({ file: files[target.at]?.file as string, index: target.index, finding: findingAt(target) });
  for (const [g, refs] of (answer.same ?? []).entries()) {
    const targets = refs.map((ref, i) => targetOf(`same[${g}][${i}]`, ref, by)).filter((t) => t !== undefined);
    const [first, ...others] = targets;
    if (first === undefined || targets.length < refs.length) continue;
    const { finding, isShortened } = folded(targets.map(findingAt), widths);
    named.leads.set(keyOf(first), finding);
    for (const member of targets) named.leadOf.set(keyOf(member), first);
    for (const other of others) named.gone.add(keyOf(other));
    named.joins.push({ into: finding, members: targets.map(placed), by, isShortened });
  }
  for (const [i, entry] of (answer.leaveOut ?? []).entries()) {
    const target = targetOf(`leaveOut[${i}].finding`, entry.finding, by);
    if (target === undefined) continue;
    named.gone.add(keyOf(target));
    if (entry.kind === 'wrong') named.leftOut.push({ ...placed(target), kind: 'wrong', checked: entry.checked });
    else {
      named.repeats.set(keyOf(target), { target, of: entry.of, by, path: `leaveOut[${i}].of` });
      named.leftOut.push({ ...placed(target), kind: 'repeat', of: entry.of });
    }
  }
}

/**
 * The finding of the files a repeat stands for in the end, `null` for one of the code checks, else what is wrong: it must
 * exist and stay. One that is itself a repeat is followed, and one of a `same` group means the finding that leads it.
 */
function followed(of: string, named: Named, find: ReturnType<typeof lookUp>['find'], codeIds: ReadonlySet<string>): Target | null | string {
  const stays = 'is left out too; name a finding that stays';
  const seen = new Set<string>();
  let ref = of;
  while (ref.includes('#')) {
    const target = find(ref);
    if (typeof target === 'string') return target;
    if (seen.has(keyOf(target))) return stays;
    seen.add(keyOf(target));
    const further = named.repeats.get(keyOf(target));
    if (further !== undefined) ref = further.of;
    else {
      const lead = named.leadOf.get(keyOf(target));
      if (lead !== undefined) return lead;
      return named.gone.has(keyOf(target)) ? stays : target;
    }
  }
  return codeIds.has(ref) ? null : 'is no finding of the code checks in this run';
}

/** Gives each repeated finding what its repeats add, and lists the repeats that name no finding that stays. */
function applyRepeats(files: readonly AnswerFile[], widths: readonly number[], named: Named, find: ReturnType<typeof lookUp>['find'], codeIds: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const findingAt = ({ at, index }: Target): ReviewFinding => files[at]?.answer.findings[index] as ReviewFinding;
  const added = new Map<string, { target: Target; repeats: ReviewFinding[] }>();
  for (const { target, of, by, path } of named.repeats.values()) {
    const to = followed(of, named, find, codeIds);
    if (typeof to === 'string') errors.push(`${by}: ${path}: ${JSON.stringify(of)} ${to}`);
    else if (to !== null) {
      const kept = added.get(keyOf(to)) ?? { target: to, repeats: [] };
      kept.repeats.push(findingAt(target));
      added.set(keyOf(to), kept);
    }
  }
  for (const [key, { target, repeats }] of added) {
    const before = named.leads.get(key) ?? findingAt(target);
    const after = withRepeats(before, repeats, widths);
    if (after !== before) named.leads.set(key, after);
  }
  return errors;
}

/** The findings of the files with the decisions of every answer carried out, or what is wrong with the decisions. */
export function applyDecisions(files: readonly AnswerFile[], widths: readonly number[], codeFindings: Report['findings']): { ok: true; files: DecidedFile[]; decided: Decided } | { ok: false; errors: string[] } {
  const { find, targetOf, errors } = lookUp(files);
  const named: Named = { joins: [], leftOut: [], leads: new Map(), leadOf: new Map(), gone: new Set(), repeats: new Map() };
  for (const file of files) {
    // a picture job sees its own pages only, and their words are not to be trusted with the findings of others
    const refused = isVisualAnswerName(file.file) ? (['same', 'leaveOut'] as const).filter((key) => file.answer[key] !== undefined) : [];
    errors.push(...refused.map((key) => `${file.file}: ${key}: only the file of the whole review may decide about findings; put it into answer.json`));
    if (refused.length === 0) readDecisions(file, files, widths, targetOf, named);
  }
  errors.push(...applyRepeats(files, widths, named, find, new Set(codeFindings.map((f) => f.id))));
  if (errors.length > 0) return { ok: false, errors };
  const left = files.map(({ file, answer }, at): DecidedFile => {
    const places = answer.findings.flatMap((_, index) => (named.gone.has(keyOf({ at, index })) ? [] : [index]));
    const findings = places.map((index) => named.leads.get(keyOf({ at, index })) ?? (answer.findings[index] as ReviewFinding));
    return { name: file, places, findings, leads: new Set(places.filter((index) => named.leads.has(keyOf({ at, index })))) };
  });
  return { ok: true, files: left, decided: { joins: named.joins, leftOut: named.leftOut } };
}
