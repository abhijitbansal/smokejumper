import { isDynamicRoute, type SpecFrontmatter } from '@smokejumper/spec';
import type { ModelClient } from './model-client';
import { buildPlannerPrompt } from './prompts/planner';
import { PlannerOutputSchema } from './schemas';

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
const MODEL_NOTE = 'Drafted by smokejumper plan from the page as it was crawled. Review it, then set status to approved in a pull request.';
const SKELETON_NOTE = 'TODO: describe what this page is for, then add flows and invariants. Drafted by smokejumper plan without a model.';

function skeletonPurpose(input: DraftSpecInput): string {
  const title = input.title.trim();
  if (title) return title.slice(0, MAX_PURPOSE);
  const h1 = /^\s*-\s*heading "([^"]+)" \[level=1\]/m.exec(input.ariaSnapshot)?.[1]?.trim();
  return (h1 || `The ${input.route} page`).slice(0, MAX_PURPOSE);
}

function pathAndQuery(url: string): string {
  const u = new URL(url);
  return u.pathname + u.search;
}

/**
 * Drafts the spec for one page (D38: the caller never overwrites an existing one). With a model it uses
 * the planner prompt; when there is no model, or the model's answer is unusable or refused for budget,
 * it writes a skeleton. A draft always has `status: draft`.
 */
export async function draftSpec(input: DraftSpecInput): Promise<DraftSpecResult> {
  const common = {
    route: input.route,
    ...(isDynamicRoute(input.route) ? { url: pathAndQuery(input.url) } : {}),
    sources: [] as string[],
    checks: {},
    status: 'draft' as const,
  };
  if (input.client) {
    const prompt = buildPlannerPrompt({
      route: input.route,
      url: input.url,
      title: input.title,
      ariaSnapshot: input.ariaSnapshot,
      links: input.links,
      hasScreenshot: input.screenshot !== undefined,
    });
    const user = [
      ...prompt.user,
      ...(input.screenshot ? [{ type: 'image' as const, mediaType: 'image/png' as const, base64: input.screenshot.toString('base64') }] : []),
    ];
    const res = await input.client.call('planner', { model: input.model, system: prompt.system, user, schema: PlannerOutputSchema, maxTokens: PLANNER_MAX_TOKENS });
    if (res.ok) {
      return {
        frontmatter: { ...common, purpose: res.value.purpose, flows: res.value.flows, invariants: res.value.invariants },
        body: MODEL_NOTE,
        drafted: 'model',
      };
    }
  }
  return {
    frontmatter: { ...common, purpose: skeletonPurpose(input), flows: [], invariants: [] },
    body: SKELETON_NOTE,
    drafted: 'skeleton',
  };
}
