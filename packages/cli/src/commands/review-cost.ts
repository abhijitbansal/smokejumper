/**
 * What an AI review costs, said before anything is read. The tool calls no model, so it can only estimate, from what the
 * reviews of its own benchmark used. Tokens, never money: the tool does not know anybody's price. Pure.
 */

/** Who reads what: `thorough` is the review as it is scored, with readers on the strongest model; `economy` gives the reading to helpers on a small one. */
export const REVIEW_COST_LEVELS = ['thorough', 'economy'] as const;
export type ReviewLevel = (typeof REVIEW_COST_LEVELS)[number];
export const isReviewLevel = (value: string): value is ReviewLevel => (REVIEW_COST_LEVELS as readonly string[]).includes(value);

/**
 * Measured, in input tokens: written to the cache as 1.25, read from it as 0.1, output as 5. Both levels are measured with
 * the agent `smokejumper-reader`, which starts with 6,000 tokens of instructions and tools: a general helper starts with about
 * 50,000 and adds about 75,000 a reader, 100,000 a job of the small model.
 */
const TOKENS = {
  /** a reader on the strongest model: 12 readers of three sites with two pages each, median error 5 percent, at most 10; how the fixed part splits between a reader and its pages is a guess */
  reader: { job: 45_000, page: 15_000, picture: 5_600 },
  /** the agent that joins what the readers found, with what a session holds before the review: 3 agents with 8 answers each */
  joinReaders: { review: 160_000, answer: 13_000 },
  /** a picture job on a small model: the 4 jobs of one review; 10 jobs of general helpers grew by the same for a picture */
  small: { job: 55_000, picture: 5_600 },
  /** a page job on a small model: the 2 jobs of that review, with 6 routes and with 2 */
  page: { job: 20_000, route: 65_000 },
  /** the agent that only brings the answers of the helpers together: that one review */
  join: { review: 170_000, job: 25_000 },
} as const;

/** What a pack holds, as far as it costs something. */
export interface ReviewSize {
  /** the readers of the thorough level, with the pages whose texts they read, the pictures they open and the answers they write */
  thorough: { readers: number; pages: number; pictures: number; answers: number };
  /** the jobs of the economy level: every address of every route, the page jobs, and the pictures of each picture job that is still to be read */
  economy: { pages: number; pageJobs: number; pictures: readonly number[] };
}

export interface LevelEstimate {
  /** the readers of the thorough level; absent at the economy level */
  readers?: number;
  /** the pages they read; absent at the economy level */
  pages?: number;
  pictures: number;
  /** the picture and page jobs of the economy level; absent at the thorough one */
  pictureJobs?: number;
  pageJobs?: number;
  /** tokens on the strongest model, on a small one and on the model of the agent that asked for the pack */
  strongest: number;
  small: number;
  own: number;
}
export type ReviewEstimate = Record<ReviewLevel, LevelEstimate>;

export function reviewEstimate({ thorough, economy }: ReviewSize): ReviewEstimate {
  const { readers, pages, pictures, answers } = thorough;
  const looked = economy.pictures.reduce((sum, n) => sum + n, 0);
  return {
    thorough: {
      readers,
      pages,
      pictures,
      strongest: readers * TOKENS.reader.job + pages * TOKENS.reader.page + pictures * TOKENS.reader.picture,
      small: 0,
      own: TOKENS.joinReaders.review + answers * TOKENS.joinReaders.answer,
    },
    economy: {
      pictures: looked,
      pictureJobs: economy.pictures.length,
      pageJobs: economy.pageJobs,
      strongest: 0,
      small: economy.pictures.length * TOKENS.small.job + looked * TOKENS.small.picture + economy.pageJobs * TOKENS.page.job + economy.pages * TOKENS.page.route,
      own: TOKENS.join.review + (economy.pictures.length + economy.pageJobs) * TOKENS.join.job,
    },
  };
}

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const millions = (tokens: number): string => `${Math.max(0.1, tokens / 1_000_000).toFixed(1)} M`;

/** What is read at a level, and by how many. */
function workOf({ readers, pages = 0, pictures, pictureJobs = 0, pageJobs = 0 }: LevelEstimate): string {
  if (readers !== undefined) return `${counted(pages, 'page')} and ${counted(pictures, 'picture')} for ${counted(readers, 'reader')}`;
  return `${pictureJobs === 0 ? 'no picture job' : `${counted(pictures, 'picture')} in ${counted(pictureJobs, 'job')}`} and the pages in ${pageJobs}`;
}

function levelLine(level: ReviewLevel, now: ReviewLevel, estimate: LevelEstimate): string {
  const { strongest, small, own } = estimate;
  const read = strongest > 0 ? `${millions(strongest)} tokens on your strongest model` : `${millions(small)} tokens on a small model`;
  return `estimate, ${level} (${level === now ? 'this pack' : `--level ${level}`}): ${workOf(estimate)}; about ${read} and ${millions(own)} on your own`;
}

/** The lines on the terminal: each level, the choice that takes no model, and how the tokens are counted. */
export const estimateLines = (estimate: ReviewEstimate, now: ReviewLevel): string[] => [
  ...REVIEW_COST_LEVELS.map((level) => levelLine(level, now, estimate[level])),
  'estimate, code checks only: no tokens; they ran already',
  'estimate: counted as new input tokens (a cached one as a tenth, a written one as five), from the reviews of our own benchmark; your agent can need half or twice as much',
];
