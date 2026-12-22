/**
 * A project below the git root, with copy in a workspace folder beside it. A Markdown file there is ignored as docs only
 * when no spec's `sources` names it and no page imports it.
 */
import { join } from 'node:path';
import { loadSpecs, type Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeImpact } from '../src/index';
import { CACHE_DIR, SPECS_DIR } from './golden-shared';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, writeFile } from './helpers';

const page = (name: string, imports = '') => `${imports}export default function ${name}() {\n  return null;\n}\n`;
const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: p\n${extra}status: approved\n---\n`;

describe('a changed Markdown file outside the project root', () => {
  let mono: string;
  let web: string;
  let specs: Spec[];

  beforeAll(async () => {
    mono = makeTempDir('sj-outside-md-');
    web = join(mono, 'apps/web');
    writeFile(web, 'app/pricing/page.tsx', page('Pricing', "import copy from '../../../../packages/content/pricing.md';\n"));
    writeFile(web, 'app/about/page.tsx', page('About'));
    writeFile(web, `${SPECS_DIR}/pricing.md`, spec('/pricing'));
    writeFile(web, `${SPECS_DIR}/about.md`, spec('/about', "sources: ['../../packages/content/legal/**']\n"));
    writeFile(mono, 'packages/content/pricing.md', '# Pricing\n');
    writeFile(mono, 'packages/content/legal/terms.md', '# Terms\n');
    writeFile(mono, 'packages/content/notes.md', '# Notes\n');
    initRepo(mono);
    commitAll(mono, 'base');
    git(mono, 'tag', 'base');
    specs = (await loadSpecs(join(web, SPECS_DIR), web)).specs;
  });
  afterAll(removeTempDirs);

  async function changed(file: string) {
    git(mono, 'checkout', '-q', '-f', '-B', 'change', 'base');
    writeFile(mono, file, '# Changed\n');
    commitAll(mono, 'change');
    const result = await computeImpact({ projectRoot: web, base: 'base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    return { affected: result.affected, escalated: result.escalated, ignored: result.ignoredFiles, reason: result.reason };
  }

  it('selects the spec of the page that imports it', async () => {
    expect(await changed('packages/content/pricing.md')).toEqual({ affected: ['pricing'], escalated: false, ignored: [], reason: { pricing: ['../../packages/content/pricing.md'] } });
  });

  it('selects the spec whose sources name it', async () => {
    expect(await changed('packages/content/legal/terms.md')).toEqual({ affected: ['about'], escalated: false, ignored: [], reason: { about: ['../../packages/content/legal/terms.md'] } });
  });

  it('is ignored when nothing names it (control)', async () => {
    expect(await changed('packages/content/notes.md')).toEqual({ affected: [], escalated: false, ignored: ['../../packages/content/notes.md'], reason: {} });
  });
});
