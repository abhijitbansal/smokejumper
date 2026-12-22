// The known secrets of a run out of what `plan` writes of a page (D427): the drafts, the flow proposals and the pack, and what
// the planner model is sent. The pictures of a page are not masked.
import type { DraftSpecResult } from '@smokejumper/ai';
import { scrubDeep } from '@smokejumper/core';
import type { Scrub } from '../provenance/known-secrets';
import type { Crawled } from './page-data';

/** The words of a page, masked. Its `pathname`, by which a spec covers it, stays as it is. */
export const scrubbedPage = (page: Crawled, scrub: Scrub): Crawled => ({
  ...page,
  url: scrub(page.url),
  title: scrub(page.title),
  ariaSnapshot: scrub(page.ariaSnapshot),
  links: page.links.map(scrub),
});

/** A draft with every text the model, or the skeleton, put into the spec masked. */
export const scrubbedDraft = (draft: DraftSpecResult, scrub: Scrub): DraftSpecResult => ({
  ...draft,
  frontmatter: scrubDeep(draft.frontmatter, scrub),
  body: scrub(draft.body),
});
