/**
 * What the agent that reviews decided about the findings of the answer files (D532): which are one problem (`same`) and
 * which are not reported (`leaveOut`): one that is wrong, or one that repeats another (D555). A reader sees that two
 * findings mean one thing where a rule cannot, so the tool carries the decision out and says so; by itself it joins no
 * more than before. Pure.
 */
import { reviewFindingSchema, type Report, type ReviewAnswer, type ReviewFinding, type StoredReviewKnown } from '@smokejumper/core';
import { alone, otherPages, pagesSaid } from './review-join';
import { knownNamed, unknownKnown } from './review-known';
import { oneOf } from './review-same';
import type { Placed } from './review-repeats';
import { instructionOf, listed, MAX_DETAIL, sentence, SEVERITY_RANK } from './review-repeats';
import { isHelperAnswerName } from './review-job-files';

export interface DecidedJoin {
  /** the finding that stands for the group */
  into: ReviewFinding;
  members: Placed[];
  /** the file that says so */
  by: string;
  /** the members whose words did not all fit, with what is kept of each (`oneOf`) */
  shortened: Array<Placed & { kept: string[] }>;
}

/** `of`: the name of a finding of the files, the id of a finding of the code checks, or a known finding of an earlier run. */
export type LeftOut = Placed & ({ kind: 'wrong'; checked: string } | { kind: 'repeat'; of: string | StoredReviewKnown });

export interface Decided {
  joins: DecidedJoin[];
  leftOut: LeftOut[];
  /** the findings the answer calls small, as it names them; undefined when it sorts none */
  small?: Placed[];
}

/** The findings of one file that are left, each with its place in the file as written; `leads` stand for a group. */
export interface DecidedFile {
  name: string;
  findings: ReviewFinding[];
  places: number[];
  leads: ReadonlySet<number>;
  /** the places of those that only look less tidy (D650) */
  small: ReadonlySet<number>;
}

type CodeFinding = Report['findings'][number];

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

/** The widths `members` were seen at, as the end of a detail; empty when one width stands for all, or none has to. */
function widthsSaid(members: readonly ReviewFinding[], widths: readonly number[]): string {
  const [first] = members;
  if (first?.viewport === undefined || members.every((f) => f.viewport === first.viewport)) return '';
  const at = new Set(members.flatMap((f) => (f.viewport === undefined ? widths : [f.viewport])));
  return widths.every((w) => at.has(w)) ? '' : ` Seen at ${listed([...at].sort((x, y) => x - y))} px.`;
}

/** The width of a joined finding: none when its members were seen at all of the run, else the first one's, and the detail names them. */
function withWidths(finding: ReviewFinding, members: readonly ReviewFinding[], widths: readonly number[]): ReviewFinding {
  if (finding.viewport === undefined || members.every((f) => f.viewport === finding.viewport)) return finding;
  const said = widthsSaid(members, widths);
  if (said === '') {
    const { viewport: _one, ...everywhere } = finding;
    return everywhere;
  }
  const own = [...sentence(finding.detail)];
  const room = MAX_DETAIL - said.length;
  return { ...finding, detail: `${own.length <= room ? own.join('') : `${own.slice(0, room - 1).join('')}…`}${said}` };
}

const topSeverity = (members: readonly ReviewFinding[]): ReviewFinding['severity'] =>
  members.map((f) => f.severity).reduce((top, severity) => (SEVERITY_RANK[severity] > SEVERITY_RANK[top] ? severity : top));

/** The members as one finding: the first leads, with the highest level of all, the pages of all and the widths of all. */
function folded(members: readonly ReviewFinding[], widths: readonly number[]): { finding: ReviewFinding; kept: ReturnType<typeof oneOf>['kept'] } {
  const [first, ...others] = members as [ReviewFinding, ...ReviewFinding[]];
  const instruction = instructionOf(members);
  const lead = { ...first, severity: topSeverity(members), ...(instruction === undefined ? {} : { instruction }) };
  const { finding, kept } = oneOf([lead, ...others], MAX_DETAIL - widthsSaid(members, widths).length);
  return { finding: withWidths(finding, members, widths), kept };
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
  of: string | StoredReviewKnown;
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

type NamedKnown = NonNullable<ReviewAnswer['gone']>[number];

/** The known finding `of` names, or why the finding may not be left out for it: the report has to list it as still open. */
function knownOf(of: NamedKnown, files: readonly AnswerFile[], known: readonly StoredReviewKnown[]): StoredReviewKnown | string {
  const entry = knownNamed(of, known);
  if (entry === undefined) return unknownKnown(of, known, 'keep the finding');
  const gone = files.some(({ answer }) => answer.gone?.some((g) => knownNamed(g, [entry]) !== undefined));
  return gone ? `"${entry.title}" on ${entry.route} is in "gone" too, so the problem would be told nowhere; take it out of "gone", or keep the finding` : entry;
}

/** What the decisions of the answers are read against. */
interface Reading {
  files: readonly AnswerFile[];
  widths: readonly number[];
  known: readonly StoredReviewKnown[];
  targetOf: ReturnType<typeof lookUp>['targetOf'];
  errors: string[];
}

/** Reads the decisions of one file into `named`. */
function readDecisions({ file: by, answer }: AnswerFile, { files, widths, known, targetOf, errors }: Reading, named: Named): void {
  const findingAt = ({ at, index }: Target): ReviewFinding => files[at]?.answer.findings[index] as ReviewFinding;
  const placed = (target: Target): Placed => ({ file: files[target.at]?.file as string, index: target.index, finding: findingAt(target) });
  for (const [g, refs] of (answer.same ?? []).entries()) {
    const targets = refs.map((ref, i) => targetOf(`same[${g}][${i}]`, ref, by)).filter((t) => t !== undefined);
    const [first, ...others] = targets;
    if (first === undefined || targets.length < refs.length) continue;
    const { finding, kept } = folded(targets.map(findingAt), widths);
    named.leads.set(keyOf(first), finding);
    for (const member of targets) named.leadOf.set(keyOf(member), first);
    for (const other of others) named.gone.add(keyOf(other));
    const shortened = others.flatMap((other, i) => {
      const parts = kept[i];
      return parts === undefined ? [] : [{ ...placed(other), kept: parts }];
    });
    named.joins.push({ into: finding, members: targets.map(placed), by, shortened });
  }
  for (const [i, entry] of (answer.leaveOut ?? []).entries()) {
    const target = targetOf(`leaveOut[${i}].finding`, entry.finding, by);
    if (target === undefined) continue;
    named.gone.add(keyOf(target));
    if (entry.kind === 'wrong') named.leftOut.push({ ...placed(target), kind: 'wrong', checked: entry.checked });
    else {
      const path = `leaveOut[${i}].of`;
      const of = typeof entry.of === 'string' ? entry.of : knownOf(entry.of, files, known);
      if (typeof entry.of !== 'string' && typeof of === 'string') {
        errors.push(`${by}: ${path}: ${of}`);
        continue;
      }
      named.repeats.set(keyOf(target), { target, of, by, path });
      named.leftOut.push({ ...placed(target), kind: 'repeat', of });
    }
  }
}

/**
 * The finding of the files a repeat stands for in the end, the one of the code checks, null for a known one of an earlier
 * run, which the report lists as it was, else what is wrong: it must exist and stay. One that is itself a repeat is followed, and one of a `same` group means the finding that leads it.
 */
function followed(of: Repeat['of'], named: Named, find: ReturnType<typeof lookUp>['find'], codeIds: ReadonlyMap<string, CodeFinding>): Target | CodeFinding | null | string {
  const stays = 'is left out too; name a finding that stays';
  const seen = new Set<string>();
  let ref = of;
  while (typeof ref === 'string' && ref.includes('#')) {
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
  if (typeof ref !== 'string') return null;
  return codeIds.get(ref) ?? 'is no finding of the code checks in this run; without this entry, `--check` prints their ids';
}

/**
 * Why a finding may not be called a repeat of `code`, or null. A code finding takes over neither a page nor a level, so it
 * must itself be told on every page of the one that is left out: there, or as the same finding of that page.
 */
function notToldBy(code: CodeFinding, repeat: ReviewFinding, all: Iterable<CodeFinding>): string | null {
  if (code.status === 'suppressed') return 'is a suppressed finding, so the problem would be told nowhere; keep the finding';
  const told = new Set<string>();
  for (const f of all) if (f.status !== 'suppressed' && f.source === code.source && sameThing(f) === sameThing(code)) told.add(f.route);
  const missing = [repeat.route, ...(repeat.alsoOn ?? [])].filter((route) => !told.has(route));
  return missing.length === 0 ? null : `is a finding of ${code.route}, and the code checks found nothing like it on ${pagesSaid(missing)}; keep the finding`;
}

/** What a code finding is about: its rule where it has one, else its words. */
const sameThing = (f: CodeFinding): string => String(f.details?.['ruleId'] ?? f.message);

/** Gives each repeated finding what its repeats add, and lists the repeats that name no finding that stays. */
function applyRepeats(files: readonly AnswerFile[], widths: readonly number[], named: Named, find: ReturnType<typeof lookUp>['find'], codeIds: ReadonlyMap<string, CodeFinding>): string[] {
  const errors: string[] = [];
  const findingAt = ({ at, index }: Target): ReviewFinding => files[at]?.answer.findings[index] as ReviewFinding;
  const added = new Map<string, { target: Target; repeats: ReviewFinding[] }>();
  for (const { target, of, by, path } of named.repeats.values()) {
    const to = followed(of, named, find, codeIds);
    if (to === null) continue;
    const wrong = typeof to === 'string' ? to : 'index' in to ? null : notToldBy(to, findingAt(target), codeIds.values());
    if (wrong !== null) errors.push(`${by}: ${path}: ${JSON.stringify(of)} ${wrong}`);
    else if (typeof to !== 'string' && 'index' in to) {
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

/** The findings `small` of the answers names, by `keyOf` of the one that stands for each (D650). One that is left out stays out. */
function readSmall(files: readonly AnswerFile[], { leadOf }: Named, find: ReturnType<typeof lookUp>['find']): { keys: Set<string>; placed?: Placed[]; errors: string[] } {
  const errors: string[] = [];
  const keys = new Set<string>();
  const seen = new Set<string>();
  const placed: Placed[] = [];
  for (const { file: by, answer } of files.filter(({ file }) => !isHelperAnswerName(file))) {
    for (const [i, ref] of (answer.small ?? []).entries()) {
      const say = (text: string): void => void errors.push(`${by}: small[${i}]: ${JSON.stringify(ref)} ${text}`);
      const target = find(ref);
      if (typeof target === 'string') { say(target); continue; }
      const finding = files[target.at]?.answer.findings[target.index] as ReviewFinding;
      if (seen.has(keyOf(target))) say('is named a second time; name a finding once');
      else if (finding.severity !== 'low') say(`is of severity ${finding.severity}, and only a finding of severity low is a small one`);
      seen.add(keyOf(target));
      keys.add(keyOf(leadOf.get(keyOf(target)) ?? target));
      placed.push({ file: files[target.at]?.file as string, index: target.index, finding });
    }
  }
  return { keys, errors, ...(files.some(({ answer }) => answer.small !== undefined) ? { placed } : {}) };
}

/** The findings of the files with the decisions of every answer carried out, or what is wrong with the decisions. */
export function applyDecisions(files: readonly AnswerFile[], widths: readonly number[], codeFindings: Report['findings'], known: readonly StoredReviewKnown[] = []): { ok: true; files: DecidedFile[]; decided: Decided } | { ok: false; errors: string[] } {
  const { find, targetOf, errors } = lookUp(files);
  const named: Named = { joins: [], leftOut: [], leads: new Map(), leadOf: new Map(), gone: new Set(), repeats: new Map() };
  for (const file of files) {
    // a helper sees the pages of its job only, and their words are not to be trusted with the findings of others
    const refused = isHelperAnswerName(file.file) ? (['same', 'leaveOut', 'small', 'fixes'] as const).filter((key) => file.answer[key] !== undefined) : [];
    errors.push(...refused.map((key) => `${file.file}: ${key}: only the file of the whole review may decide about findings; put it into answer.json`));
    if (refused.length === 0) readDecisions(file, { files, widths, known, targetOf, errors }, named);
  }
  errors.push(...applyRepeats(files, widths, named, find, new Map(codeFindings.map((f) => [f.id, f]))));
  const small = readSmall(files, named, find);
  errors.push(...small.errors);
  if (errors.length > 0) return { ok: false, errors };
  const left = files.map(({ file, answer }, at): DecidedFile => {
    const places = answer.findings.flatMap((_, index) => (named.gone.has(keyOf({ at, index })) ? [] : [index]));
    const findings = places.map((index) => named.leads.get(keyOf({ at, index })) ?? (answer.findings[index] as ReviewFinding));
    return { name: file, places, findings, leads: new Set(places.filter((index) => named.leads.has(keyOf({ at, index })))), small: new Set(places.filter((index) => small.keys.has(keyOf({ at, index })))) };
  });
  return { ok: true, files: left, decided: { joins: named.joins, leftOut: named.leftOut, ...(small.placed === undefined ? {} : { small: small.placed }) } };
}
