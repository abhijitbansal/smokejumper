/**
 * The 401 of an anonymous visitor (D455) in a spec with flows, through the real flow executor: its first page load already
 * carries the phase of a flow. After a flow sent a sign-in form, the same answer is a fault again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** Asks who the visitor is as it loads, and has a button that works without any request. */
const ACCOUNT = `<button id="g" type="button">Go</button><p id="o"></p>
<script>fetch('/api/me');document.getElementById('g').addEventListener('click',function(){document.getElementById('o').textContent='done';});</script>`;
/** Asks nothing as it loads. The button sends a sign-in form, then asks who the visitor is. */
const SIGN_IN = `<button id="g" type="button">Sign in</button><p id="o"></p>
<script>document.getElementById('g').addEventListener('click',async function(){await fetch('/api/login',{method:'POST'});await fetch('/api/me');document.getElementById('o').textContent='done';});</script>`;

const flow = (id: string, step: string) => `  - id: ${id}\n    steps:\n      - ${step}\n    expect: 'shows "done"'\n`;
const spec = (route: string, flows: string) => `---\nroute: ${route}\npurpose: See the account.\nflows:\n${flows}status: approved\n---\n`;

describe('a 401 to an anonymous visitor in a spec with flows', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/account': respond.html(page(ACCOUNT)),
        '/sign-in': respond.html(page(SIGN_IN)),
        '/api/me': respond.json(401, {}),
        '/api/login': respond.json(200, {}),
      },
    });
  });
  afterAll(async () => {
    await site.close();
  });

  async function run(route: string, flows: string) {
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440] }),
      'smokejumper/specs/account.md': spec(route, flows),
    });
    const { code } = await runCli(['run', '--no-model'], { cwd });
    const { report } = await latestRun(cwd);
    const asked = (report.findings as Array<{ message: string; gating: boolean }>).filter((f) => f.message.startsWith('GET /api/me returned 401'));
    return { code, asked: asked.map((f) => f.gating), flows: report.summary.flows };
  }

  it('does not gate when it comes with the page load that starts each flow', async () => {
    const r = await run('/account', flow('first', 'Click Go') + flow('second', 'Click Go'));
    expect(r).toMatchObject({ asked: [false], code: 0, flows: { passed: 2, failed: 0 } });
  });

  it('gates when a flow sent a sign-in form before it was asked', async () => {
    const r = await run('/sign-in', flow('sign-in', 'Click Sign in'));
    expect(r).toMatchObject({ asked: [true], code: 1, flows: { passed: 1, failed: 0 } });
  });
});
