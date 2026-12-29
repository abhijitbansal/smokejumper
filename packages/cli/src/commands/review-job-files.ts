/** The names of the files of `review/` that a helper reads or writes: the picture jobs (D443), the page jobs and what one reader does of both (D665). */

export const visualJobFile = (n: number): string => `visual-${n}.md`;
export const visualAnswerFile = (n: number): string => `visual-answer-${n}.json`;
export const pageJobFile = (n: number): string => `pages-${n}.md`;
export const pageAnswerFile = (n: number): string => `pages-answer-${n}.json`;
export const readFileName = (n: number): string => `read-${n}.md`;

// a job number as a pack writes one, 1 to 999: a new pack removes these files, so no other name of a user's may match
/** A name the visual pass of this tool gives a file of `review/`, now or in 0.5.0 (`visual.md`, `visual-answer.json`). */
export const isVisualFile = (name: string): boolean => /^(visual(-[1-9]\d{0,2})?\.md|visual-answer(-[1-9]\d{0,2})?\.json)$/.test(name);
export const isVisualAnswerName = (name: string): boolean => /^visual-answer(-\d+)?\.json$/.test(name);
const isPageFile = (name: string): boolean => /^((pages|read)-[1-9]\d{0,2}\.md|pages-answer-[1-9]\d{0,2}\.json)$/.test(name);

/** A file of any job of a pack. */
export const isJobFile = (name: string): boolean => isVisualFile(name) || isPageFile(name);
/** The answer of a helper, who read pages: it may report, and never decide about the findings of others (D540). */
export const isHelperAnswerName = (name: string): boolean => isVisualAnswerName(name) || /^pages-answer-\d+\.json$/.test(name);
