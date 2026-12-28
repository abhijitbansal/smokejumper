// Dark mode (D572, issue #16) through the built CLI: a contrast fault that only dark mode has, beside a page that is
// readable in both schemes.
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

const DARK = '@media (prefers-color-scheme: dark) { body { background: #111; color: #eee } a { color: #9cf } }';
const themed = (rules: string, body: string): string => page(body, `<style>body { background: #fff; color: #111 } ${DARK} ${rules}</style>`);
// #333 on white is readable; on #111 it is not
const DIM = themed('.hint { color: #333 }', '<p class="hint">A hint that dark mode hides.</p>');
const CLEAN = themed('', '<p>Readable in both.</p>');

const routes = {
  '/': respond.html(themed('', '<a href="/dim">dim</a>')),
  '/dim': respond.html(DIM),
  '/clean': respond.html(CLEAN),
};
let server: TestServer;
beforeAll(async () => {
  server = await startServer({ routes });
});
afterAll(() => server.close());

const config = (extra: Record<string, unknown> = {}): string =>
  configYaml({ baseURL: server.url, framework: 'generic', viewports: [375, 768, 1440], ...extra });
const specText = (route: string, extra = ''): string => `---\nroute: ${route}\npurpose: test\nstatus: approved\n${extra}---\n`;
const project = (specs: Record<string, string>, extra: Record<string, unknown> = {}): Promise<string> =>
  tempProject({ 'smokejumper.config.yaml': config(extra), ...Object.fromEntries(Object.entries(specs).map(([id, text]) => [`smokejumper/specs/${id}.md`, text])) });

type Report = Awaited<ReturnType<typeof latestRun>>['report'];
const passesOf = (report: Report, route: string): string[] =>
  report.pages.filter((p: any) => p.route === route).map((p: any) => `${p.viewport}${p.colorScheme ? ` ${p.colorScheme}` : ''}`);
const contrastOf = (report: Report): any[] => report.findings.filter((f: any) => f.details?.ruleId === 'color-contrast');

describe('colorSchemes', () => {
  it('passes a fault of dark alone with [light], and reports it as dark with [light, dark]', async () => {
    const cwd = await project({ dim: specText('/dim'), clean: specText('/clean') });
    const light = await runCli(['run'], { cwd });
    const before = (await latestRun(cwd)).report;
    expect([light.code, contrastOf(before), passesOf(before, '/dim')]).toEqual([0, [], ['375', '768', '1440']]);

    await writeFile(join(cwd, 'smokejumper.config.yaml'), config({ colorSchemes: ['light', 'dark'] }));
    const both = await runCli(['run'], { cwd });
    const { report, dir } = await latestRun(cwd);

    expect(passesOf(report, '/dim')).toEqual(['375', '375 dark', '768', '1440', '1440 dark']);
    expect(contrastOf(report).map((f) => [f.route, f.colorSchemes, f.viewports])).toEqual([['/dim', ['dark'], [375, 1440]]]);
    expect(both.stderr).toContain('/dim@375 dark 1 finding');
    expect(both.stderr).toContain('(4 in dark)');
    // every pass kept a picture of its own, so no dark one wrote over a light one
    const pictures: string[] = report.pages.map((p: any) => p.screenshot);
    expect(new Set(pictures).size).toBe(10);
    await Promise.all(pictures.map((path) => access(join(dir, path))));
    // nothing is timed twice: a dark pass beside a light one is not measured
    const measured = report.pages.filter((p: any) => p.colorScheme === 'dark').map((p: any) => p.metrics);
    expect(measured).toEqual([{}, {}, {}, {}]);
  });

  it('keeps one finding, and the light fingerprint, for a fault of both schemes', async () => {
    const cwd = await project({ home: specText('/') });
    routes['/'] = respond.html(themed('.pale { color: #777; background: #888 }', '<p class="pale">Unreadable everywhere.</p>'));
    await runCli(['run'], { cwd });
    const light = contrastOf((await latestRun(cwd)).report);
    await writeFile(join(cwd, 'smokejumper.config.yaml'), config({ colorSchemes: ['light', 'dark'] }));
    await runCli(['run'], { cwd });
    const both = contrastOf((await latestRun(cwd)).report);

    expect(light).toHaveLength(1);
    expect(both.map((f) => [f.fingerprint, f.colorSchemes])).toEqual([[light[0].fingerprint, undefined]]);
  });

  it('lets a spec ask for dark alone, at every viewport', async () => {
    const cwd = await project({ dim: specText('/dim', 'colorSchemes: [dark]\n'), clean: specText('/clean') });
    await runCli(['run'], { cwd });
    const { report } = await latestRun(cwd);

    expect(passesOf(report, '/dim')).toEqual(['375 dark', '768 dark', '1440 dark']);
    expect(passesOf(report, '/clean')).toEqual(['375', '768', '1440']);
    expect(contrastOf(report).map((f) => [f.route, f.colorSchemes, f.viewports])).toEqual([['/dim', ['dark'], [375, 768, 1440]]]);
  });

  it('says a title that routes share is of dark, in a run of dark alone', async () => {
    const cwd = await project({ dim: specText('/dim'), clean: specText('/clean') }, { colorSchemes: ['dark'] });
    await runCli(['run'], { cwd });
    const { report } = await latestRun(cwd);
    const shared = report.findings.filter((f: any) => f.details?.ruleId === 'repeated-title');

    expect(shared.map((f: any) => [f.details.routes, f.colorSchemes])).toEqual([[['/clean', '/dim'], ['dark']]]);
  });

  it('crawls in both schemes and finds each page once', async () => {
    routes['/'] = respond.html(themed('', '<a href="/dim">dim</a>'));
    const cwd = await project({}, { colorSchemes: ['light', 'dark'] });
    await runCli(['crawl', server.url], { cwd });
    const { report } = await latestRun(cwd);

    expect(passesOf(report, '/dim')).toEqual(['375', '375 dark', '768', '1440', '1440 dark']);
    expect(passesOf(report, '/')).toEqual(['375', '375 dark', '768', '1440', '1440 dark']);
    expect(contrastOf(report).map((f) => [f.route, f.colorSchemes])).toEqual([['/dim', ['dark']]]);
  });
});
