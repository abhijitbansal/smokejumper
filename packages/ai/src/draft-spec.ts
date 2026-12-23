import { redactText } from '@smokejumper/core';
import { isDynamicRoute, type SpecFrontmatter } from '@smokejumper/spec';
import { refusingMask } from './mask-address';
import type { ModelClient } from './model-client';
import { buildPlannerPrompt } from './prompts/planner';
import { PlannerOutputSchema, type PlannerOutput } from './schemas';

export interface DraftSpecInput {
  route: string;
  url: string;
  title: string;
  ariaSnapshot: string;
  links: string[];
  screenshot?: Buffer;
  client: ModelClient | null;
  model: string;
}

export interface DraftSpecResult {
  frontmatter: SpecFrontmatter;
  body: string;
  drafted: 'model' | 'skeleton';
}

const MAX_PURPOSE = 300;
/** Sonnet 5.5 thinks by default and thinking counts toward max_tokens, so the cap leaves room for both (D231). */
const PLANNER_MAX_TOKENS = 8000;
export const MODEL_NOTE = 'Drafted by smokejumper plan from the page as it was crawled. Review it, then set status to approved in a pull request.';
const SKELETON_NOTE = 'TODO: describe what this page is for, then add flows and invariants. Drafted by smokejumper plan without a model.';

/** Masked before it is cut: the text is a page's, and a secret across the cut has no shape any more. */
const asPurpose = (text: string): string => redactText(text).slice(0, MAX_PURPOSE);

function skeletonPurpose(input: DraftSpecInput): string {
  const title = input.title.trim();
  if (title) return asPurpose(title);
  const h1 = /^\s*-\s*heading "([^"]+)" \[level=1\]/m.exec(input.ariaSnapshot)?.[1]?.trim();
  return asPurpose(h1 || `The ${input.route} page`);
}

function pathAndQuery(url: string): string {
  const u = new URL(url);
  return u.pathname + u.search;
}

/** The frontmatter fields every draft shares: the route, the concrete url of a dynamic route, no sources or checks, `status: draft`. */
function draftCommon(input: { route: string; url: string }) {
  return {
    route: input.route,
    ...(isDynamicRoute(input.route) ? { url: pathAndQuery(input.url) } : {}),
    sources: [] as string[],
    checks: {},
    status: 'draft' as const,
  };
}

/** Builds the draft spec of one page from a planner answer (a model's, or an agent's) with `note` as its body. Pure. */
export function draftFromPlannerOutput(input: { route: string; url: string }, output: PlannerOutput, note: string): DraftSpecResult {
  return {
    frontmatter: { ...draftCommon(input), purpose: output.purpose, flows: output.flows, invariants: output.invariants },
    body: note,
    drafted: 'model',
  };
}

/**
 * Drafts the spec for one page (D38: the caller never overwrites an existing one). With a model it uses
 * the planner prompt; when there is no model, or the model's answer is unusable or refused for budget,
 * it writes a skeleton. A draft always has `status: draft`.
 */
export async function draftSpec(input: DraftSpecInput): Promise<DraftSpecResult> {
  if (input.client) {
    const page = {
      route: input.route,
      url: input.url,
      title: input.title,
      ariaSnapshot: input.ariaSnapshot,
      links: input.links,
      hasScreenshot: input.screenshot !== undefined,
    };
    const prompt = buildPlannerPrompt(page);
    const user = [
      ...prompt.user,
      ...(input.screenshot ? [{ type: 'image' as const, mediaType: 'image/png' as const, base64: input.screenshot.toString('base64') }] : []),
    ];
    const res = await input.client.call('planner', { model: input.model, system: prompt.system, user, schema: refusingMask(PlannerOutputSchema, page), maxTokens: PLANNER_MAX_TOKENS });
    if (res.ok) return draftFromPlannerOutput(input, res.value, MODEL_NOTE);
  }
  return {
    frontmatter: { ...draftCommon(input), purpose: skeletonPurpose(input), flows: [], invariants: [] },
    body: SKELETON_NOTE,
    drafted: 'skeleton',
  };
}
