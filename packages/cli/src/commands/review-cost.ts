/**
 * What an AI review costs, said before anything is read. The tool calls no model, so it can only estimate, from what the
 * reviews of its own benchmark used. Tokens, never money: the tool does not know anybody's price. Pure.
 */

/** Who reads what: `thorough` is the review as it is scored, `economy` gives the reading to helpers on a small model. */
export const REVIEW_COST_LEVELS = ['thorough', 'economy'] as const;
export type ReviewLevel = (typeof REVIEW_COST_LEVELS)[number];
export const isReviewLevel = (value: string): value is ReviewLevel => (REVIEW_COST_LEVELS as readonly string[]).includes(value);

/**
 * Measured on reviews of 0.8, in input tokens: written to the cache as 1.25, read from it as 0.1, output as 5. A
 * general helper starts with about 50,000 tokens of instructions and tools, which is the larger part of `strongest.job`. The
 * economy level is measured with the agent `smokejumper-reader`, which starts with 6,000: a general helper adds about 100,000 a job.
 */
const TOKENS = {
  /** a picture job on the strongest model: 85 jobs, median error 6 percent */
  strongest: { job: 90_000, picture: 5_000 },
  /** the agent that reads the pages itself, checks, decides and attaches: 15 agents, off by up to a half */
  own: { review: 250_000, route: 110_000 },
  /** a picture job on a small model: the 4 jobs of one review; 10 jobs of general helpers grew by the same for a picture */
  small: { job: 55_000, picture: 5_600 },
  /** a page job on a small model: the 2 jobs of that review, with 6 routes and with 2 */
  page: { job: 20_000, route: 65_000 },
  /** the agent that only brings the answers of the helpers together: that one review */
  join: { review: 170_000, job: 25_000 },
} as const;

/** What a pack holds, as far as it costs something. */
export interface ReviewSize {
  /** the pages to read: every address of every route */
  pages: number;
  /** how many page jobs the economy level makes of the routes */
  pageJobs: number;
  /** the pictures of each picture job that is still to be read, for each level: an answer kept for one may not do for the other */
  pictures: Record<ReviewLevel, readonly number[]>;
}

export interface LevelEstimate {
  pictures: number;
  pictureJobs: number;
  pageJobs: number;
  /** tokens on the strongest model, on a small one and on the model of the agent that asked for the pack */
  strongest: number;
  small: number;
  own: number;
}
export type ReviewEstimate = Record<ReviewLevel, LevelEstimate>;

export function reviewEstimate({ pages, pageJobs, pictures }: ReviewSize): ReviewEstimate {
  const looked = (level: ReviewLevel) => ({ pictures: pictures[level].reduce((sum, n) => sum + n, 0), pictureJobs: pictures[level].length });
  const read = (level: ReviewLevel, model: { job: number; picture: number }): number => looked(level).pictureJobs * model.job + looked(level).pictures * model.picture;
  return {
    thorough: { ...looked('thorough'), pageJobs: 0, strongest: read('thorough', TOKENS.strongest), small: 0, own: TOKENS.own.review + pages * TOKENS.own.route },
    economy: {
      ...looked('economy'),
      pageJobs,
      strongest: 0,
      small: read('economy', TOKENS.small) + pageJobs * TOKENS.page.job + pages * TOKENS.page.route,
      own: TOKENS.join.review + (pictures.economy.length + pageJobs) * TOKENS.join.job,
    },
  };
}

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const millions = (tokens: number): string => `${Math.max(0.1, tokens / 1_000_000).toFixed(1)} M`;

function levelLine(level: ReviewLevel, now: ReviewLevel, { pictures, pictureJobs, pageJobs, strongest, small, own }: LevelEstimate): string {
  const looked = pictureJobs === 0 ? 'no picture job' : `${counted(pictures, 'picture')} in ${counted(pictureJobs, 'job')}`;
  const read = pageJobs === 0 ? '' : ` and the pages in ${pageJobs}`;
  const helpers = [...(strongest > 0 ? [`${millions(strongest)} tokens on your strongest model`] : []), ...(small > 0 ? [`${millions(small)} tokens on a small model`] : [])];
  const tokens = helpers.length === 0 ? `${millions(own)} tokens on your own model` : `${helpers.join(' and ')} and ${millions(own)} on your own`;
  return `estimate, ${level} (${level === now ? 'this pack' : `--level ${level}`}): ${looked}${read}; about ${tokens}`;
}

/** The lines on the terminal: each level, the choice that takes no model, and how the tokens are counted. */
export const estimateLines = (estimate: ReviewEstimate, now: ReviewLevel): string[] => [
  ...REVIEW_COST_LEVELS.map((level) => levelLine(level, now, estimate[level])),
  'estimate, code checks only: no tokens; they ran already',
  'estimate: counted as new input tokens (a cached one as a tenth, a written one as five), from the reviews of our own benchmark; your agent can need half or twice as much',
];
