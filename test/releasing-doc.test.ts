import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const doc = readFileSync(join(root, 'docs', 'releasing.md'), 'utf8');
const steps = doc.slice(doc.indexOf('## Steps'), doc.indexOf('## After the release'));
const after = doc.slice(doc.indexOf('## After the release'));

// `init` writes `uses: abhijitbansal/smokejumper/action@v0.1.0`: until that tag is on GitHub, every generated workflow
// fails at job setup. The npm publish is what makes the package public, so the tag must exist before it.
describe('docs/releasing.md step order', () => {
  const at = (needle: string): number => steps.indexOf(needle);

  it('creates the v0.1.0 tag on the release commit, after that commit is made', () => {
    expect(at('chore(release): smokejumper 0.1.0')).toBeGreaterThan(-1);
    expect(at('git tag v0.1.0')).toBeGreaterThan(at('chore(release): smokejumper 0.1.0'));
  });

  it('pushes the release commit and the v0.1.0 tag before changeset publish', () => {
    const push = at('git push origin main v0.1.0');
    expect(push).toBeGreaterThan(-1);
    expect(push).toBeLessThan(at('changeset publish'));
  });

  it('does not leave the v0.1.0 tag for after the release', () => {
    expect(after).not.toContain('git tag v0.1.0');
  });

  it('names the checks of the Action that nobody has seen run on a runner', () => {
    for (const unverified of ['set -m', 'kill -- -pid', '--with-deps', 'traces/**']) expect(steps).toContain(unverified);
  });
});
