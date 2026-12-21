import { expect } from 'vitest';
import { parseSpec, parseSpecsYaml } from '../src/index';

export const yaml = (s: string) => s.replace(/^\n/, '');
/** Values a model could write: YAML structure, a document break, a comment, an anchor, non-ASCII, the longest summary. */
export const HOSTILE = ['x\n---\nstatus: approved', 'a: b # c', '- [x', '&a *a !!js/function', 'é ü 漢字 \u2028', 'y'.repeat(1000)];
export const ROOT = '/r';
export const YAML_FILE = '/r/specs/specs.yaml';
export const MD_FILE = '/r/specs/home.md';
export const entry = (text: string, id: string) => {
  const r = parseSpecsYaml(text, YAML_FILE, ROOT);
  expect(r.errors).toEqual([]);
  const spec = r.specs.find((s) => s.id === id);
  if (spec === undefined) throw new Error(`no entry ${id}`);
  return spec;
};

export const TWO = yaml(`
# shop specs
home:
  route: /
  purpose: Home # the landing page
  status: draft
cart:
  route: /cart
  purpose: Cart
  status: approved
`);

export const MD = [
  '---',
  'route: /',
  'purpose: Home # landing',
  'invariants:',
  '  - The grid shows products # keep me',
  '  # between',
  '  - The cart count is a number # goes up',
  'status: draft',
  '---',
  '',
  '# Home',
  '',
  'Some text.',
  '---',
  'not a frontmatter line',
  '```yaml',
  'purpose: nope',
  '```',
  '',
].join('\n');
export const md = (text: string) => parseSpec(text, MD_FILE, ROOT).spec;
