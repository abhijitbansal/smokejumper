import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

const SPECS_FILE = 'smokejumper/specs/specs.yaml';
const SPECS = `# two pages
noisy:
  route: /noisy
  purpose: Logs an error.
  status: approved
hushed:
  route: /hushed
  purpose: Logs the same error, known.
  status: approved
  checks:
    console:
      ignore:
        - { pattern: boom widget, reason: Known widget noise. }
`;

describe('YAML spec files', () => {
  let server: TestServer;
  beforeAll(async () => {
    const noisy = respond.html(page('<script>console.error("boom widget")</script>'));
    server = await startServer({ routes: { '/noisy': noisy, '/hushed': noisy } });
  });
  afterAll(() => server.close());

  const project = (specs: string) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440] });\n`,
        [SPECS_FILE]: specs,
      },
      { linkCli: true },
    );

  it('run reads specs.yaml, and each finding points at its entry: the route line, or the suppression line', async () => {
    const cwd = await project(SPECS);
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(1); // noisy gates; hushed is suppressed
    const { report } = await latestRun(cwd);
    expect(report.pages.map((p: any) => p.specId).sort()).toEqual(['hushed', 'noisy']);
    const byRoute = (route: string) => report.findings.find((f: any) => f.route === route && f.source === 'console');
    expect([byRoute('/noisy').status, byRoute('/noisy').evidence.specFile, byRoute('/noisy').evidence.specLine]).toEqual([
      'new',
      SPECS_FILE,
      3,
    ]);
    expect([byRoute('/hushed').status, byRoute('/hushed').evidence.specFile, byRoute('/hushed').evidence.specLine]).toEqual([
      'suppressed',
      SPECS_FILE,
      13,
    ]);
  });

  it('run --spec selects one YAML entry by its id', async () => {
    const cwd = await project(SPECS);
    const r = await runCli(['run', '--no-model', '--spec', 'hushed'], { cwd });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.pages.map((p: any) => p.specId)).toEqual(['hushed']);
  });

  it('run exits 2 and names file:line for an invalid entry', async () => {
    const cwd = await project(SPECS.replace('purpose: Logs an error.', 'purpos: Logs an error.'));
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${SPECS_FILE}:4: unknown key "purpos" in spec "noisy"`);
  });
});
