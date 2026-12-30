/**
 * The summary of an answer (D541): what was found and what to do first, in bullets that name their findings. The ingest
 * follows each name through every join to the finding the report holds, and refuses a bullet that names or counts what is
 * not there. It never changes a finding, a count or the exit code. Pure.
 */
import { eachReviewFinding, MAX_SUMMARY_BULLETS, MIN_SUMMARY_BULLETS, type Finding, type Report, type ReviewAnswer, type ReviewFinding, type StoredReviewKnown, type StoredReviewSummary } from '@smokejumper/core';
import { groupFindings, levelOf, type FindingGroup } from '@smokejumper/report';
import type { applyDecisions, Decided } from './review-decide';
import { notReportedAgain, saysAgain } from './review-known';
import type { Dropped } from './review-repeats';
import { numberProblems, type NamedFacts } from './review-summary-numbers';
import { pageProblems } from './review-summary-pages';
import { isHelperAnswerName } from './review-job-files';

interface AnswerFile {
  file: string;
  answer: ReviewAnswer;
}

/** What became of the findings of the files, in the words of `mergeAnswers`. */
export interface Merging {
  settled: Extract<ReturnType<typeof applyDecisions>, { ok: true }>;
  dropped: readonly Dropped[];
  /** the kept findings of each file, and the place of each in its file */
  kept: ReadonlyArray<readonly ReviewFinding[]>;
  keptAt: ReadonlyArray<readonly number[]>;
  /** for each finding of the review, those of `kept` it was made of */
  members: ReadonlyArray<readonly ReviewFinding[]>;
  findings: readonly ReviewFinding[];
  codeFindings: Report['findings'];
  routes: readonly string[];
  /** what the pack listed as reported by an earlier review */
  known: readonly StoredReviewKnown[];
}

/** `review` and `known` are places in the `review.findings` and `review.known` of the report as it will be stored. */
type Resolved = { code: Finding } | { review: number } | { known: number } | { problem: string; /** no finding has this name, or several have it */ unknown?: true };

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
/** The cards of a report that are a problem to someone: all but the ignored ones. */
export const problemCards = (findings: Report['findings']): FindingGroup[] => groupFindings(findings).filter((group) => levelOf(group) !== 'ignored');

/** Finds what a name of a bullet or of `fixes` stands for in the review as it will be stored; `listed` is its `known`. */
export function resolver(files: readonly AnswerFile[], merging: Merging, listed: readonly StoredReviewKnown[]): (ref: string) => Resolved {
  const { settled, dropped, kept, keptAt, members, findings, codeFindings } = merging;
  const placeOf = new Map<ReviewFinding, number>(members.flatMap((made, place) => made.map((finding) => [finding, place] as const)));
  const sizes = files.map((f) => `${f.file} ${f.answer.findings.length}`).join(', ');
  /** A repeat of an earlier review's finding means that one; where a finding of this run says it again, the report lists that. */
  const ofKnown = (entry: StoredReviewKnown): Resolved => {
    const at = listed.indexOf(entry);
    return at === -1 ? { review: findings.findIndex((f) => eachReviewFinding([f]).some((one) => saysAgain(one, entry))) } : { known: at };
  };
  const ofFile = (name: string, index: number): Resolved => {
    const named = files.flatMap((f, at) => (f.file === name ? [at] : []));
    if (named.length > 1) return { problem: `could be of ${named.length} files with this name; rename one`, unknown: true };
    const [at] = named;
    if (at === undefined || files[at]?.answer.findings[index] === undefined) return { problem: `is no finding of these files (${sizes}; the first finding of a file is #0)`, unknown: true };
    const isIt = (p: { file: string; index: number }): boolean => p.file === name && p.index === index;
    const left = settled.decided.leftOut.find(isIt);
    if (left?.kind === 'wrong') return { problem: `was left out as wrong: ${left.checked}; name another finding` };
    if (left !== undefined) {
      // a repeat means the finding it repeats, as a drop of the tool's own does
      if (typeof left.of !== 'string') return ofKnown(left.of);
      const cut = left.of.lastIndexOf('#');
      return cut === -1 ? { problem: `repeats a code check; name ${left.of}` } : ofFile(left.of.slice(0, cut), Number(left.of.slice(cut + 1)));
    }
    // the first of a join stands for the others
    const lead = settled.decided.joins.find((join) => join.members.some(isIt))?.members[0];
    if (lead !== undefined && !isIt(lead)) return ofFile(lead.file, lead.index);
    const drop = dropped.find(isIt);
    if (drop?.of !== undefined) return ofFile(drop.of.file, drop.of.index);
    if (drop !== undefined) return { problem: `repeats a code check; name ${drop.check}` };
    const finding = kept[at]?.[keptAt[at]?.indexOf(index) ?? -1];
    const place = finding === undefined ? undefined : placeOf.get(finding);
    return place === undefined ? { problem: 'is not in the review; name one that `--check` lists' } : { review: place };
  };
  return (ref) => {
    const cut = ref.lastIndexOf('#');
    if (cut !== -1) return ofFile(ref.slice(0, cut), Number(ref.slice(cut + 1)));
    const code = codeFindings.find((f) => f.id === ref);
    if (code === undefined) return { problem: 'is no finding of the code checks in this run; without the summary, `--check` prints their ids' };
    return code.status === 'suppressed' ? { problem: 'is ignored in this report; name another finding' } : { code };
  };
}

/** Every text and number in a value, each by itself: `[375,1440]` written as one text would read as one number. */
function leavesOf(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  return typeof value === 'object' ? Object.values(value).flatMap(leavesOf) : [String(value)];
}

/** The words of a finding where a number of the page can stand. An id, a hash and a file name hold digits that say nothing. */
const wordsOf = ({ route, urls, url, viewports, message, selector, request, details }: Finding): string[] => leavesOf([route, urls, url, viewports, message, selector, request, details]);

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** The findings of a card that are not ignored: a card may hold both. */
export const liveMembers = (card: FindingGroup): Finding[] => card.members.filter((m) => m.status !== 'suppressed');

const ofLevel = (cards: readonly FindingGroup[], level: ReturnType<typeof levelOf>): FindingGroup[] => cards.filter((card) => levelOf(card) === level);

/** The verdict counts a page that did not load apart from the problems, the header with them: a bullet may do either. */
const twoWays = (cards: readonly FindingGroup[], more = 0): number[] => unique([cards.filter((card) => !(card.gating && card.first.source === 'page')).length + more, cards.length + more]);

/** What a bullet names, for the check of its numbers. `earlier` are the findings of an earlier review among it. */
function factsOf(cards: readonly FindingGroup[], reviewed: readonly ReviewFinding[], earlier: readonly StoredReviewKnown[], run: { cards: readonly FindingGroup[]; reviewed: number; pages: number }): NamedFacts {
  const members = cards.flatMap(liveMembers);
  const pages = unique([...members.map((m) => m.route), ...reviewed.flatMap((f) => [f.route, ...(f.alsoOn ?? [])]), ...earlier.map((k) => k.route)]);
  // one of an earlier review is a problem the bullet names, and then one the run has beside its own
  const named = reviewed.length + earlier.length;
  return {
    problem: { named: twoWays(cards, named), all: unique([...twoWays(run.cards, run.reviewed), ...twoWays(run.cards, run.reviewed + earlier.length)]) },
    must: { named: twoWays(ofLevel(cards, 'must')), all: twoWays(ofLevel(run.cards, 'must')) },
    should: { named: twoWays(ofLevel(cards, 'should')), all: twoWays(ofLevel(run.cards, 'should')) },
    page: { named: [pages.length], all: [run.pages] },
    texts: [...members.flatMap(wordsOf), ...reviewed.flatMap(leavesOf), ...earlier.flatMap(({ route, url, title }) => [route, url, title])],
    // "3 articles" for three pages: a count of what it names is true under any noun
    counts: [members.length, cards.length + named, pages.length],
  };
}

/** The file whose summary counts, or what is wrong with where it stands. */
function summaryFile(files: readonly AnswerFile[]): { file?: AnswerFile; errors: string[] } {
  const holding = files.filter((f) => (f.answer.summary?.length ?? 0) > 0);
  // a picture job sees its own pages only, and their words are not to be trusted with the findings of others (D540)
  const jobs = holding.filter((f) => isHelperAnswerName(f.file));
  if (jobs.length > 0) return { errors: jobs.map((f) => `${f.file}: summary: only the file of the whole review may hold one; put it into answer.json`) };
  if (holding.length > 1) return { errors: [`summary: stands in ${holding.length} files (${holding.map((f) => f.file).join(', ')}); leave it in one`] };
  return { ...(holding[0] === undefined ? {} : { file: holding[0] }), errors: [] };
}

/** How many findings of an earlier review a bullet can name: those that a finding was left out as a repeat of. */
export const earlierRepeated = (decided: Decided | undefined): number => new Set((decided?.leftOut ?? []).flatMap((left) => (left.kind === 'repeat' && typeof left.of !== 'string' ? [left.of] : []))).size;

/**
 * The fewest bullets a summary takes, none when there is nothing to name. The problems of the run set it: what only an
 * earlier review reported may be named, and asks for no bullet more.
 */
export function leastBullets(problems: number, earlier: number): number | undefined {
  if (problems > 0) return Math.min(MIN_SUMMARY_BULLETS, problems);
  return earlier > 0 ? 1 : undefined;
}

/** How many bullets the run takes, when the summary has another number. */
function lengthProblem(bullets: number, problems: number, earlier: number): string | undefined {
  const least = leastBullets(problems, earlier);
  if (least === undefined) return 'this run holds no problem to name; leave the key out';
  if (bullets >= least && bullets <= MAX_SUMMARY_BULLETS) return undefined;
  const few = problems < MIN_SUMMARY_BULLETS ? ` (it holds ${counted(problems, 'problem')})` : '';
  return `${counted(bullets, 'bullet')}, and this run needs ${least} to ${MAX_SUMMARY_BULLETS}${few}`;
}

/** The summary of the answers with the findings each bullet names in the stored review, none when no answer has one, or every error. */
export function settleSummary(files: readonly AnswerFile[], merging: Merging): { ok: true; summary?: StoredReviewSummary[] } | { ok: false; errors: string[] } {
  const { file, errors } = summaryFile(files);
  if (errors.length > 0) return { ok: false, errors };
  const bullets = file?.answer.summary;
  if (file === undefined || bullets === undefined) return { ok: true };
  const say = (text: string): void => void errors.push(`${file.file}: summary${text}`);
  const cards = problemCards(merging.codeFindings);
  const problems = cards.length + merging.findings.length;
  const wrongLength = lengthProblem(bullets.length, problems, earlierRepeated(merging.settled.decided));
  if (wrongLength !== undefined) return { ok: false, errors: [`${file.file}: summary: ${wrongLength}`] };
  // the `known` of the report, in its order: `storedReview` takes the same, and marks those called gone
  const listed = notReportedAgain(merging.known, eachReviewFinding(merging.findings));
  const resolve = resolver(files, merging, listed);
  const summary = bullets.map(({ text, findings: refs }, i): StoredReviewSummary => {
    const found = refs.map((ref) => ({ ref, to: resolve(ref) }));
    const code = unique(found.flatMap(({ to }) => ('code' in to ? [to.code.id] : [])));
    const review = unique(found.flatMap(({ to }) => ('review' in to ? [to.review] : [])));
    const earlier = unique(found.flatMap(({ to }) => ('known' in to ? [to.known] : [])));
    const unknown = found.flatMap(({ ref, to }, j) => ('problem' in to ? [`[${i}].findings[${j}]: ${JSON.stringify(ref)} ${to.problem}`] : []));
    unknown.forEach(say);
    const named = cards.filter((card) => card.members.some((m) => code.includes(m.id)));
    const must = i === 0 ? cards.find((card) => levelOf(card) === 'must') : undefined;
    // the counts of a bullet with a wrong name would be wrong for that reason alone
    if (unknown.length === 0) {
      const facts = factsOf(named, review.map((at) => merging.findings[at] as ReviewFinding), earlier.map((at) => listed[at] as StoredReviewKnown), { cards, reviewed: merging.findings.length, pages: unique(merging.routes).length });
      for (const problem of [...pageProblems(text, merging.routes, facts.texts), ...numberProblems(text, facts)]) say(`[${i}].text: ${problem}`);
      if (must !== undefined && ofLevel(named, 'must').length === 0) say(`[0]: this run has a Must fix problem, and the first bullet names none; start with one, such as ${liveMembers(must)[0]?.id}`);
    }
    return { text, findings: code, review, ...(earlier.length === 0 ? {} : { known: earlier }) };
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, summary };
}
