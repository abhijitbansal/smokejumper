/**
 * What the agent that reviews decided about the findings of the answer files (D532): which are one problem (`same`) and
 * which are none (`leaveOut`). A reader sees that two findings mean one thing where a rule cannot, so the tool carries the
 * decision out and says so; by itself it joins no more than before. Pure.
 */
import type { ReviewAnswer, ReviewFinding } from '@smokejumper/core';
import { alone, asOne, otherPages } from './review-join';
import type { Placed } from './review-repeats';
import { listed, MAX_DETAIL, sentence, SEVERITY_RANK } from './review-repeats';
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

export interface LeftOut extends Placed {
  why: string;
}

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

/** Every reference of the answers looked up, with what is wrong with them. */
function lookUp(files: readonly AnswerFile[]): { targetOf: (path: string, ref: string, by: string) => Target | undefined; errors: string[] } {
  const errors: string[] = [];
  const taken = new Set<string>();
  const sizes = files.map((f) => `${f.file} ${f.answer.findings.length}`).join(', ');
  const targetOf = (path: string, ref: string, by: string): Target | undefined => {
    const say = (text: string): undefined => void errors.push(`${by}: ${path}: ${JSON.stringify(ref)} ${text}`);
    const cut = ref.lastIndexOf('#');
    const named = files.flatMap((f, at) => (f.file === ref.slice(0, cut) ? [at] : []));
    if (named.length > 1) return say(`could be of ${named.length} files with this name; rename one`);
    const [at] = named;
    const index = Number(ref.slice(cut + 1));
    if (at === undefined || files[at]?.answer.findings[index] === undefined) return say(`is no finding of these files (${sizes}; the first finding of a file is #0)`);
    if (taken.has(`${at}#${index}`)) return say('is named a second time; name a finding once');
    taken.add(`${at}#${index}`);
    return { at, index };
  };
  return { targetOf, errors };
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

/** The members as one finding: the first leads, with the highest level of all, the pages of all and the widths of all. */
function folded(members: readonly ReviewFinding[], widths: readonly number[]): { finding: ReviewFinding; isShortened: boolean } {
  const [first, ...others] = members as [ReviewFinding, ...ReviewFinding[]];
  const severity = members.reduce((top, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[top] ? f.severity : top), first.severity);
  const lead = { ...first, severity };
  const whole = asOne([lead, ...others]);
  if (whole !== undefined) return { finding: withWidths(whole, members, widths), isShortened: false };
  const pages = otherPages(members);
  return { finding: withWidths(pages.length === 0 ? lead : alone({ ...lead, alsoOn: pages }), members, widths), isShortened: true };
}

/** The findings of the files with the decisions of every answer carried out, or what is wrong with the decisions. */
export function applyDecisions(files: readonly AnswerFile[], widths: readonly number[]): { ok: true; files: DecidedFile[]; decided: Decided } | { ok: false; errors: string[] } {
  const { targetOf, errors } = lookUp(files);
  const findingAt = ({ at, index }: Target): ReviewFinding => files[at]?.answer.findings[index] as ReviewFinding;
  const placed = (target: Target): Placed => ({ file: files[target.at]?.file as string, index: target.index, finding: findingAt(target) });
  const gone = files.map(() => new Set<number>());
  const leads = files.map(() => new Map<number, ReviewFinding>());
  const decided: Decided = { joins: [], leftOut: [] };
  for (const { file: by, answer } of files) {
    // a picture job sees its own pages only, and their words are not to be trusted with the findings of others
    const refused = isVisualAnswerName(by) ? (['same', 'leaveOut'] as const).filter((key) => answer[key] !== undefined) : [];
    errors.push(...refused.map((key) => `${by}: ${key}: only the file of the whole review may decide about findings; put it into answer.json`));
    if (refused.length > 0) continue;
    for (const [g, refs] of (answer.same ?? []).entries()) {
      const targets = refs.map((ref, i) => targetOf(`same[${g}][${i}]`, ref, by)).filter((t) => t !== undefined);
      const [first, ...others] = targets;
      if (first === undefined || targets.length < refs.length) continue;
      const { finding, isShortened } = folded(targets.map(findingAt), widths);
      leads[first.at]?.set(first.index, finding);
      for (const other of others) gone[other.at]?.add(other.index);
      decided.joins.push({ into: finding, members: targets.map(placed), by, isShortened });
    }
    for (const [i, { finding: ref, why }] of (answer.leaveOut ?? []).entries()) {
      const target = targetOf(`leaveOut[${i}].finding`, ref, by);
      if (target === undefined) continue;
      gone[target.at]?.add(target.index);
      decided.leftOut.push({ ...placed(target), why });
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const left = files.map(({ file, answer }, at): DecidedFile => {
    const places = answer.findings.flatMap((_, index) => (gone[at]?.has(index) === true ? [] : [index]));
    const own = leads[at] ?? new Map<number, ReviewFinding>();
    return { name: file, places, findings: places.map((index) => own.get(index) ?? (answer.findings[index] as ReviewFinding)), leads: new Set(own.keys()) };
  });
  return { ok: true, files: left, decided };
}
