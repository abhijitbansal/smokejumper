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

type Job = Pick<PackedJob, 'job' | 'answer' | 'routes'>;

export interface PackedWork {
  pictures: readonly Job[];
  pages: readonly Job[];
}

const isAnswered = (files: readonly string[]): ((job: Job) => boolean) => {
  const names = new Set(files.map((file) => basename(file)));
  return ({ answer }) => names.has(basename(answer));
};

/** The page jobs of an economy pack with no answer among `files`: nobody read their pages. */
export const unansweredPages = ({ pages }: PackedWork, files: readonly string[]): Job[] => pages.filter((job) => !isAnswered(files)(job));

/**
 * The reviewer's own list names the page at every width of the pack; with no list nothing speaks against it. Each helper of the
 * economy level lists its own pages at most, so there a page that no list names is one whose helper wrote none (`isEach`).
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

/** The routes of the pack that were read, pictures and text. */
export function readRoutes(packed: PackedJudge, work: PackedWork, files: readonly string[], answer: ReviewAnswer): string[] {
  if (/\btext[ -]?only\b/i.test(answer.reviewer.model ?? '')) return [];
  // at the thorough level the pages are read by the one who writes the answer of the whole review
  const isEconomy = packed.level === 'economy';
  if (!isEconomy && files.every((file) => isHelperAnswerName(basename(file)))) return [];
  const covers = (jobs: readonly Job[], route: string): boolean => {
    const own = jobs.filter((job) => job.routes.includes(route));
    return own.length > 0 && own.every(isAnswered(files));
  };
  return packed.offered.routes
    .filter((offer) => covers(work.pictures, offer.route) && (!isEconomy || covers(work.pages, offer.route)) && saysRead(answer.reviewed, offer, packed.offered.widths, isEconomy))
    .map((offer) => offer.route);
}
