/** What a pack says of the picture jobs that an earlier reading answers. The model and the run come from a file: data, in code quotes. */
import { basename } from 'node:path';
import type { StoredReviewStoredAnswer } from '@smokejumper/core';
import { siteValue } from './review-paths';

/** Who read an answer that is used again, in which run and when. */
export type ReadBy = Pick<StoredReviewStoredAnswer, 'model' | 'run' | 'readAt'>;

/** `own` is the id of the run of the pack: it may take up an answer of its own. */
const byWhom = ({ model, run, readAt }: ReadBy, own: string | undefined): string =>
  `by ${model === undefined ? 'a model that was not named' : siteValue(model)} in ${run.split('/').at(-1) === own ? 'this run' : `the run ${siteValue(run)}`} on ${readAt.slice(0, 10)}`;

interface Answered {
  job: string;
  stored?: ReadBy;
}

/** The jobs of one reading run and model together, in the order of the first of each. */
function grouped(jobs: readonly Answered[], own: string | undefined): Array<{ names: string[]; by: string }> {
  const groups = new Map<string, string[]>();
  for (const { job, stored } of jobs) {
    if (stored === undefined) continue;
    const by = byWhom(stored, own);
    groups.set(by, [...(groups.get(by) ?? []), basename(job)]);
  }
  return [...groups].map(([by, names]) => ({ names, by }));
}

/** The paragraph of `pack.md`; nothing when every job is to be read. */
export function answeredLines(jobs: readonly Answered[], own?: string): string[] {
  const groups = grouped(jobs, own);
  if (groups.length === 0) return [];
  return [
    'Answered already, so nobody reads them again: their answers are in place, and the line under "Attach the answers" takes them in.',
    '',
    ...groups.map(({ names, by }) => `- ${names.map((name) => `\`${name}\``).join(', ')}: ${by}`),
    '',
  ];
}

/** The lines on the terminal. */
export const answeredNotes = (jobs: readonly Answered[], own?: string): string[] =>
  grouped(jobs, own).map(
    ({ names, by }) => `answered already: ${names.join(', ')}, ${by}; ${names.length === 1 ? 'its answer is' : 'their answers are'} used again (--fresh has ${names.length === 1 ? 'it' : 'them'} read anew)`,
  );

/** The job file of a job that is answered: its task is left out, so that no reader does it by mistake. */
export function answeredJobMarkdown({ job, of, routes, stored, own }: { job: number; of: number; routes: readonly string[]; stored: ReadBy; own?: string | undefined }): string {
  return [
    `# Visual pass, job ${job} of ${of}: answered already`,
    '',
    `There is nothing to do here. The pictures, the page texts and the words of this job are those of an earlier one, so its answer is used again: read ${byWhom(stored, own)}. It is in \`visual-answer-${job}.json\` beside this file, and \`pack.md\` attaches it.`,
    '',
    `Pages: ${routes.map(siteValue).join(', ')}`,
    '',
    'To have the pictures read anew, write the pack again with `--fresh`.',
    '',
  ].join('\n');
}
