/**
 * Which pages of a pack were really read. A pack only offers a page; it counts as read when every job that shows it has its
 * answer among the attached files, and the reviewer does not say otherwise. `--skip-unchanged` hangs on this alone.
 */
import { basename } from 'node:path';
import type { ReviewAnswer } from '@smokejumper/core';
import { isHelperAnswerName } from './review-job-files';
import type { PackedJudge } from './review-judge';
import { samePage } from './review-known';
import type { PackedJob } from './review-reuse';

type Job = Pick<PackedJob, 'job' | 'answer' | 'routes' | 'stored'>;
/** `elsewhere`: the sizes of its pages that were given to another reader */
type PageJob = Job & { elsewhere?: ReadonlyArray<{ route: string; widths: readonly number[] }> | undefined };

export interface PackedWork {
  pictures: readonly Job[];
  pages: readonly PageJob[];
}

const isAnswered = (files: readonly string[]): ((job: Job) => boolean) => {
  const names = new Set(files.map((file) => basename(file)));
  return ({ answer }) => names.has(basename(answer));
};

/** What is missing among the answer `files` of a pack, a line each: a review that looks finished would hide that nobody read a page. */
export function missingAnswers({ pages, pictures }: PackedWork, files: readonly string[]): string[] {
  const open = (jobs: readonly Job[]): Array<{ n: string; routes: string; stored?: string }> =>
    jobs.filter((job) => !isAnswered(files)(job)).map(({ job, routes, answer, stored }) => ({ n: /\d+/.exec(basename(job))?.[0] ?? '', routes: routes.join(', '), ...(stored === undefined ? {} : { stored: basename(answer) }) }));
  return [
    ...open(pages).map(({ n, routes }) => `no answer of page job ${n} is attached: nobody read ${routes}`),
    ...open(pictures).map(({ n, routes, stored }) => `no answer of picture job ${n} is attached: ${stored === undefined ? `nobody looked at the pictures of ${routes}` : `the one of an earlier run is there, in ${stored}, for ${routes}`}`),
    ...(files.every((file) => isHelperAnswerName(basename(file))) ? ['answer.json is not attached: nobody has joined what the helpers found'] : []),
  ];
}

/** Whether the one who wrote an answer says that they saw no picture. */
export const isTextOnly = (answer: Pick<ReviewAnswer, 'reviewer'>): boolean => /\btext[ -]?only\b/i.test(answer.reviewer.model ?? '');

/** An answer file that was taken: what it says itself, before the files were joined. */
export interface AnswerFile {
  file: string;
  answer: Pick<ReviewAnswer, 'reviewer' | 'reviewed'>;
}

/**
 * The reviewer's own list names the page at every width of the pack; with no list nothing speaks against it. Each helper that
 * was given pages is asked by its own list (`helperRead`), so there a page that the joined lists do not name is no page left out (`isEach`).
 */
function saysRead(reviewed: ReviewAnswer['reviewed'], { route, urls }: PackedJudge['offered']['routes'][number], widths: readonly number[], isEach: boolean): boolean {
  if (reviewed === undefined) return true;
  const entries = reviewed.filter((entry) => entry.route === route);
  if (isEach && entries.length === 0) return true;
  return urls.every((url) => {
    const of = entries.filter((entry) => entry.url === undefined || samePage(entry.url, url));
    return of.some((entry) => entry.viewports === undefined) || (of.length > 0 && widths.every((width) => of.some((entry) => entry.viewports?.includes(width))));
  });
}

/** The answer that a helper wrote for a job. */
const answerOf = (job: Job, given: readonly AnswerFile[]): AnswerFile['answer'] | undefined => given.find(({ file }) => basename(file) === basename(job.answer))?.answer;

/** Each helper that was given the page has it in the list of its own answer, when that has a list. */
const helperRead = (jobs: readonly Job[], given: readonly AnswerFile[], offer: PackedJudge['offered']['routes'][number], widths: readonly number[]): boolean =>
  jobs.filter((job) => job.routes.includes(offer.route)).every((job) => saysRead(answerOf(job, given)?.reviewed, offer, widths, false));

/** The same of the pictures, at any width: a job may hold those of some widths only. */
const picturesRead = (jobs: readonly Job[], given: readonly AnswerFile[], route: string): boolean =>
  jobs.filter((job) => job.routes.includes(route)).every((job) => answerOf(job, given)?.reviewed?.some((entry) => entry.route === route) ?? true);

/** The routes of the pack that were read, pictures and text: `given` are the answer files, `answer` what they say together. */
export function readRoutes(packed: PackedJudge, work: PackedWork, given: readonly AnswerFile[], answer: ReviewAnswer): string[] {
  const files = given.map(({ file }) => file);
  // the pictures of a job whose reader saw none were read by nobody
  const seen = given.filter((one) => !isTextOnly(one.answer)).map(({ file }) => file);
  // without helpers the pages are read by the one who writes the answer of the whole review; a pack for helpers says so itself, also when its list of jobs is damaged
  const isByJobs = packed.level === 'economy' || packed.readers === true || work.pages.length > 0;
  // a reader looks at the pictures too: one that saw none did not read the page as asked
  const readBy = packed.readers === true ? seen : files;
  // a reader is asked for the sizes it was given: `--max-pictures` may have sent the others to another one
  const widthsOf = (route: string): number[] => {
    const others = new Set(work.pages.flatMap(({ elsewhere = [] }) => elsewhere.filter((page) => page.route === route).flatMap((page) => page.widths)));
    return packed.offered.widths.filter((width) => !others.has(width));
  };
  // whose answer is that of the whole review is told by its name: the files come in any order
  const own = given.filter(({ file }) => !isHelperAnswerName(basename(file)));
  if (!isByJobs && own.length === 0) return [];
  // at the economy level the texts are read apart from the pictures
  if (packed.level !== 'economy' && own.some((one) => isTextOnly(one.answer))) return [];
  const covers = (jobs: readonly Job[], route: string, by: readonly string[]): boolean => {
    const showing = jobs.filter((job) => job.routes.includes(route));
    return showing.length > 0 && showing.every(isAnswered(by));
  };
  return packed.offered.routes
    .filter((offer) => covers(work.pictures, offer.route, seen) && picturesRead(work.pictures, given, offer.route) && (!isByJobs || (covers(work.pages, offer.route, readBy) && helperRead(work.pages, given, offer, widthsOf(offer.route)))) && saysRead(answer.reviewed, offer, widthsOf(offer.route), isByJobs))
    .map((offer) => offer.route);
}
