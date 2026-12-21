/**
 * A secret value the run knows is not only kept out of the request logs: the finding of the same request holds it in its
 * message and address, so it is taken out there too, after the fingerprints are made.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';
import { heldFiles } from './share-copy-helpers';

const SECRET = 'hunter2-long-value';

let site: TestServer;
beforeAll(async () => {
  site = await startServer({
    routes: {
      // the app writes the value in an address of its own, which answers 500, and in its console
      '/': respond.html(page(`<p>x</p><script>fetch('/data/${SECRET}/list'); console.error('token ${SECRET} rejected')</script>`)),
      [`/data/${SECRET}/list`]: (_q, r) => { r.writeHead(500); r.end('no'); },
    },
  });
});
afterAll(() => site.close());

/** One run of the page, and every text the run wrote that a person may send: the report files and what the copy holds. */
async function ran(http: string) {
  const dir = await tempProject(
    {
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440]${http} });\n`,
      'smokejumper/specs/home.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
    },
    { linkCli: true },
  );
  const r = await runCli(['run', '--no-model'], { cwd: dir });
  expect(r.code).toBe(1);
  const { report, dir: runDir } = await latestRun(dir);
  const names = await readdir(runDir);
  const texts = await Promise.all(['report.json', 'report.html', 'summary.md', 'junit.xml'].map((name) => readFile(join(runDir, name), 'utf8')));
  const copy = names.find((name) => name.endsWith('.html') && name !== 'report.html') as string;
  const held = [...heldFiles(await readFile(join(runDir, copy), 'utf8'))].filter(([name]) => !/\.(png|jpe?g|webp)$/.test(name));
  return { report, texts: [...texts, ...held.map(([, bytes]) => bytes.toString('utf8'))].join('\n') };
}

const identities = (report: { findings: Array<{ fingerprint: string; groupKey: string }> }) => report.findings.map((f) => `${f.fingerprint} ${f.groupKey}`).sort();

describe('a known secret in the findings of a run', () => {
  it('is in no report file and not in the copy, and the fingerprints are those of the same run without it', async () => {
    const plain = await ran('');
    const guarded = await ran(`, http: { headers: { 'x-api-key': '${SECRET}' } }`);

    // positive control: with no such header the value is an ordinary word of the page, and it is in the findings
    expect(plain.texts).toContain(SECRET);
    expect(guarded.texts).not.toContain(SECRET);
    expect(guarded.report.findings.map((f: { request?: { url: string } }) => f.request?.url).filter(Boolean)).toContain(`${site.url}/data/REDACTED/list`);
    expect(identities(guarded.report)).toEqual(identities(plain.report));
  });
});
