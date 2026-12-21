/**
 * The committed Chart.js bundle that `report.html` embeds (D415): it is what the generator makes from the installed packages, it is
 * safe inside a script element of a page with a hash-only CSP, and it carries the licences of the code in it.
 */
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CHART_BUNDLE, CHART_LICENCES } from '../packages/report/src/html/vendor/chart-bundle';
import { buildChartModule } from '../scripts/chart-bundle';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const chartDir = realpathSync(join(root, 'node_modules', 'chart.js'));
const colorDir = join(dirname(chartDir), '@kurkle', 'color');
const versionOf = (dir: string): string => (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string }).version;

describe('the committed chart bundle', () => {
  it('is what the generator makes from the installed packages (else run gen:chart-bundle)', async () => {
    const committed = readFileSync(join(root, 'packages', 'report', 'src', 'html', 'vendor', 'chart-bundle.ts'), 'utf8');
    expect(await buildChartModule()).toBe(committed);
  });

  it('holds nothing that ends a script element or opens a comment or a script in it', () => {
    expect(CHART_BUNDLE).not.toMatch(/<\/script/i);
    expect(CHART_BUNDLE).not.toContain('<!--');
    expect(CHART_BUNDLE).not.toMatch(/<script/i);
  });

  it('sets one global, the Chart of the installed version, with the bar and the line charts it draws', () => {
    const sandbox: Record<string, unknown> = {};
    sandbox['globalThis'] = sandbox;
    runInNewContext(CHART_BUNDLE, sandbox);
    const added = Object.keys(sandbox).filter((key) => key !== 'globalThis');
    expect(added).toEqual(['SJChart']);
    const Chart = sandbox['SJChart'] as { version: string; registry: { getController(id: string): unknown; getScale(id: string): unknown; getPlugin(id: string): unknown } };
    expect(Chart.version).toBe(versionOf(chartDir));
    for (const id of ['bar', 'line']) expect(Chart.registry.getController(id), id).toBeDefined();
    for (const id of ['linear', 'category']) expect(Chart.registry.getScale(id), id).toBeDefined();
    for (const id of ['tooltip', 'legend']) expect(Chart.registry.getPlugin(id), id).toBeDefined();
    expect(() => Chart.registry.getController('doughnut')).toThrow(); // control: only the parts used are bundled
  });

  it.each([
    ['chart.js', () => chartDir],
    ['@kurkle/color', () => colorDir],
  ])('names %s with its version and carries its licence, in the module and in the script itself', (name, dir) => {
    const file = readdirSync(dir()).find((f) => /^licen[cs]e(\.\w+)?$/i.test(f))!;
    const licence = readFileSync(join(dir(), file), 'utf8').trim();
    for (const text of [CHART_LICENCES, CHART_BUNDLE]) {
      expect(text).toContain(`${name} ${versionOf(dir())}`);
      expect(text.replace(/\r/g, '')).toContain(licence.replace(/\r/g, ''));
    }
  });

  it('is a tree-shaken and minified build, not the whole library', () => {
    expect(CHART_BUNDLE.length).toBeLessThan(200_000);
  });
});
