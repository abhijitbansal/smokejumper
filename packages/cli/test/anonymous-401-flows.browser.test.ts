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
const SIGN_IN = `<button id="g" type="button">Go</button><p id="o"></p>
<script>document.getElementById('g').addEventListener('click',async function(){await fetch('/api/login',{method:'POST'});await fetch('/api/me');document.getElementById('o').textContent='done';});</script>`;

/** Asks who the visitor is as it loads, with a credential that the server refuses. */
const BEARER = `<button id="g" type="button">Go</button><p id="o"></p>
<script>fetch('/api/me',{headers:{authorization:'Bearer abc'}});document.getElementById('g').addEventListener('click',function(){document.getElementById('o').textContent='done';});</script>`;
/**
 * The button sends a form into a new tab, which is where the flow goes on. The first page asks who the visitor is only once
 * that tab has loaded, and the tab shows "done" only once the answer is in: no timing decides what the check sees.
 */
const intoNewTab = (method: string) => `<form method="${method}" target="_blank" action="/signed-in"><button>Go</button></form>
<script>const c=new BroadcastChannel('flow');c.onmessage=async function(){await fetch('/api/me');c.postMessage('asked');};</script>`;
const NEW_TAB = `<p id="o"></p>
<script>const c=new BroadcastChannel('flow');c.onmessage=function(){document.getElementById('o').textContent='done';};c.postMessage('loaded');</script>`;

const flow = (id: string, step: string) => `  - id: ${id}\n    steps:\n      - ${step}\n    expect: 'shows "done"'\n`;
const spec = (route: string, flows: string) => `---\nroute: ${route}\npurpose: See the account.\nflows:\n${flows}status: approved\n---\n`;

describe('a 401 to an anonymous visitor in a spec with flows', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/account': respond.html(page(ACCOUNT)),
        '/sign-in': respond.html(page(SIGN_IN)),
        '/bearer': respond.html(page(BEARER)),
        '/post-tab': respond.html(page(intoNewTab('post'))),
        '/get-tab': respond.html(page(intoNewTab('get'))),
        '/signed-in': respond.html(page(NEW_TAB)),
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
    const r = await run('/sign-in', flow('sign-in', 'Click Go'));
    expect(r).toMatchObject({ asked: [true], code: 1, flows: { passed: 1, failed: 0 } });
  });

  it('gates when the request carried an authorization header, also as the page loads', async () => {
    const r = await run('/bearer', flow('first', 'Click Go'));
    expect(r).toMatchObject({ asked: [true], code: 1, flows: { passed: 1, failed: 0 } });
  });

  it('gates when the sign-in form was sent into a new tab', async () => {
    const r = await run('/post-tab', flow('sign-in', 'Click Go'));
    expect(r).toMatchObject({ asked: [true], code: 1, flows: { passed: 1, failed: 0 } });
  });

  it('does not gate when the form sent into a new tab only reads', async () => {
    const r = await run('/get-tab', flow('search', 'Click Go'));
    expect(r).toMatchObject({ asked: [false], code: 0, flows: { passed: 1, failed: 0 } });
  });
});
