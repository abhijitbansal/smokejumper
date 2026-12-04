import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { draftSpec, type ModelClient } from '@smokejumper/ai';
import type { ReportDraft } from '@smokejumper/core';
import { resolveSpecUrl, serializeSpec, specFileName, type ResolvedConfig } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { visit } from './page-data';

/**
 * A draft spec for each new route of a changed-only run (PLAN.md: never silently skipped). Drafts go
 * to `<runDir>/drafts/`, never into the specs folder; a dynamic route has no concrete URL, so it gets none.
 * They are reported but never gate.
 */
export async function draftNewRoutes(opts: {
  routes: string[];
  baseURL: string;
  config: ResolvedConfig;
  browser: Browser;
  client: ModelClient | null;
  runDir: string;
}): Promise<{ drafts: ReportDraft[]; texts: Record<string, string> }> {
  const drafts: ReportDraft[] = [];
  const texts: Record<string, string> = {};
  const taken = new Set<string>();
  const concrete = opts.routes.filter((r) => !/\[.+\]/.test(r));
  const pages = await Promise.all(concrete.map(async (route) => ({ route, page: await visit(opts.browser, resolveSpecUrl(opts.baseURL, route), opts.client !== null) })));
  const made = await Promise.all(
    pages.map(async ({ route, page }) => {
      const known = 'title' in page;
      return {
        route,
        draft: await draftSpec({
          route,
          url: resolveSpecUrl(opts.baseURL, route),
          title: known ? page.title : '',
          ariaSnapshot: known ? page.ariaSnapshot : '',
          links: known ? page.links : [],
          ...(known && page.screenshot ? { screenshot: page.screenshot } : {}),
          client: opts.client,
          model: opts.config.model.planner,
        }),
      };
    }),
  );
  if (made.length > 0) await mkdir(join(opts.runDir, 'drafts'), { recursive: true });
  for (const { route, draft } of made) {
    const name = specFileName(route, taken);
    taken.add(name);
    const text = serializeSpec(draft.frontmatter, draft.body);
    await writeFile(join(opts.runDir, 'drafts', name), text);
    drafts.push({ route, file: `drafts/${name}`, drafted: draft.drafted });
    texts[`drafts/${name}`] = text;
  }
  return { drafts, texts };
}
