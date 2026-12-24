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
  ...(page.newTabLinks === undefined ? {} : { newTabLinks: page.newTabLinks.map(scrub) }),
  ...(page.narrowHiddenLinks === undefined ? {} : { narrowHiddenLinks: page.narrowHiddenLinks.map(scrub) }),
});

/** Flows with their steps and expectations masked. A flow id is a name with a shape of its own: it stays, as in a report. */
export const maskedFlows = <F extends { id: string }>(flows: readonly F[], scrub: Scrub): F[] => flows.map((flow) => ({ ...scrubDeep(flow, scrub), id: flow.id }));

/** What a model or an agent wrote for a spec, with its free text masked. Flow ids and tags are names and stay. */
export function maskedText<T extends { flows?: ReadonlyArray<{ id: string }> | undefined; tags?: readonly string[] | undefined }>(value: T, scrub: Scrub): T {
  return {
    ...scrubDeep(value, scrub),
    ...(value.flows === undefined ? {} : { flows: maskedFlows(value.flows, scrub) }),
    ...(value.tags === undefined ? {} : { tags: value.tags }),
  };
}

/** A draft with every text the model, or the skeleton, put into the spec masked. */
export const scrubbedDraft = (draft: DraftSpecResult, scrub: Scrub): DraftSpecResult => ({
  ...draft,
  frontmatter: maskedText(draft.frontmatter, scrub),
  body: scrub(draft.body),
});
