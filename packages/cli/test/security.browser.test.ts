import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { CLEAN_PAGE, latestRun, page, runCli, tempProject, configYaml } from './helpers';
import { heldFiles } from './share-copy-helpers';

interface ReportFinding {
  source: string;
  status: string;
  gating: boolean;
  route: string;
  message: string;
  groupKey?: string;
  fingerprint: string;
  details?: { ruleId?: string; subject?: string };
}

const securityOf = (report: { findings: ReportFinding[] }) => report.findings.filter((f) => f.source === 'security');
const subjectOf = (f: ReportFinding): string => String(f.details?.subject);
/** Rule and subject of each finding; a `secret-in-url` one names its parameter too, which only the message holds. */
const ruleTargets = (report: { findings: ReportFinding[] }) =>
  securityOf(report)
    .map((f) => [f.details?.ruleId, subjectOf(f), /parameter "([^"]+)"/.exec(f.message)?.[1]].filter(Boolean).join(' '))
    .sort();

const config = (url: string, extra: Record<string, unknown> = {}) =>
  configYaml({ baseURL: url, viewports: [1440], ...extra });
const spec = (route: string) => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\nstatus: approved\n---\n`;

const project = (url: string, routes: string[] = ['/'], extra: Record<string, unknown> = {}) =>
  tempProject(
    {
      'smokejumper.config.yaml': config(url, extra),
      ...Object.fromEntries(routes.map((route, i) => [`smokejumper/specs/page-${i}.md`, spec(route)])),
    },
  );

// One marker per channel, so a leak names its channel. Each is built at run time; the tail is what must never appear.
const MARK = {
  html: 'AK' + 'IA' + 'SJMARKERHTML0001',
  script: 'AK' + 'IA' + 'SJMARKERSCRP0001',
  console: ['AK', 'IA', 'SJMARKERCONS0001'],
  urlJwt: ['eyJ' + 'sjmarkerurlhead', 'eyJ' + 'sjmarkerurlbody', 'sjmarkerurlsign'],
  encodedJwt: ['eyJ' + 'sjmarkerenchead', 'eyJ' + 'sjmarkerencbody', 'sjmarkerencsign'],
  urlParam: 'sjmarkerparam' + '0123456789',
  cookie: 'sjmarkercookie' + '0123456789',
  header: 'sjmarkerheader' + '0123456789',
  // the console check cuts a message at 500 characters: this one starts short of the cut and ends past it
  longJwt: ['eyJ' + 'sjmarkerlonghead', 'eyJ' + 'sjmarkerlongbody', 'sjmarkerlongsign'],
  // one character written as %4D, after enough characters to match the shape on their own
  partly: ['gh', `p_${'0'.repeat(36)}%4DARKERPART`],
  // a key inside a message that also reads as a URL, so a parameter rule could take its header first
  keyInUrl: ['-----BEGIN ' + 'PRIVATE KEY-----', 'MIIEsjmarkerpemurl0123456', '-----END ' + 'PRIVATE KEY-----'],
  // and a key on one line, as a text snapshot writes it
  keyOneLine: ['-----BEGIN ' + 'RSA PRIVATE KEY----- Proc-Type: 4,ENCRYPTED DEK-Info: AES-128-CBC,0F0F0F0F', 'MIIEsjmarkerpemline012345', '-----END ' + 'RSA PRIVATE KEY-----'],
  // under a signature name of a signed URL, which alone would be left unreported
  signature: ['gh', `p_sjmarkersig${'0'.repeat(25)}`],
};
const TAILS = ['SJMARKERHTML0001', 'SJMARKERSCRP0001', 'SJMARKERCONS0001', 'sjmarkerurl', 'sjmarkerenc', 'sjmarkerparam', 'sjmarkercookie', 'sjmarkerheader', 'sjmarkerlong', 'ARKERPART', 'sjmarkerpem', 'sjmarkersig'];
const BINARY = /\.(png|jpe?g|webp|zip)$/;

/** A list of parts as a script expression that joins them, so the page's HTML never holds the whole value. */
const joined = (parts: string[], with_ = ''): string => `${JSON.stringify(parts)}.join(${JSON.stringify(with_)})`;

/** Every file of a run directory that is not an image or a trace, and every file the copy to send holds packed inside it, by path. */
async function textFiles(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || BINARY.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const name = path.slice(dir.length + 1);
    out[name] = await readFile(path, 'utf8');
    for (const [held, bytes] of heldFiles(out[name])) if (!BINARY.test(held)) out[`${name}!${held}`] = bytes.toString('utf8');
  }
  return out;
}

function expectNoTail(outputs: Record<string, string>): void {
  for (const [name, text] of Object.entries(outputs)) {
    for (const tail of TAILS) expect(text.includes(tail), `${tail} in ${name}`).toBe(false);
  }
}

describe('the security check never prints a secret', () => {
  let other: TestServer;
  let site: TestServer;
  let otherHost: string;
  beforeAll(async () => {
    other = await startServer({ routes: { '/pixel.png': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 'image/svg+xml') } });
    otherHost = new URL(other.url).host;
    const script = [
      `const literal = '${MARK.script}';`,
      `console.error('boot key ' + ${joined(MARK.console)});`,
      `new Image().src = '${other.url}/pixel.png?data=' + ${joined(MARK.urlJwt, '.')};`,
      // a name that is in no credential list: only the shape of the value can mask it
      `new Image().src = '${other.url}/pixel.png?payload=' + ${joined(MARK.encodedJwt, '%2E')};`,
      `new Image().src = '${other.url}/pixel.png?api_key=' + ${joined(['sjmarker', 'param0123456789'])};`,
      `console.error('x '.repeat(232) + ${joined(MARK.longJwt, '.')} + ' y'.repeat(100));`,
      `new Image().src = '${other.url}/pixel.png?note=' + ${joined(MARK.partly)};`,
      `console.error('POST https://h.test/sign?key=' + ${joined(MARK.keyInUrl, '\n')} + ' failed');`,
      `console.error(${joined(MARK.keyOneLine, ' ')});`,
      `new Image().src = '${other.url}/pixel.png?sv=1&sig=' + ${joined(MARK.signature)};`,
    ].join('\n');
    const body = page(`<p>${MARK.html}</p><script>${script}</script>`);
    site = await startServer({
      documentHeaders: false,
      routes: { '/': respond.cookie('sid', MARK.cookie, (req, res) => (res.setHeader('x-powered-by', MARK.header), respond.html(body)(req, res))) },
    });
  });
  afterAll(async () => {
    await site.close();
    await other.close();
  });

  const expectedRules = () =>
    [
      'cookie-flags sid',
      'missing-headers content-security-policy',
      'missing-headers frame-protection',
      'missing-headers referrer-policy',
      'missing-headers x-content-type-options',
      'secret-in-page aws-access-key-id',
      `secret-in-url ${otherHost} api_key`,
      `secret-in-url ${otherHost} data`,
      `secret-in-url ${otherHost} note`,
      `secret-in-url ${otherHost} payload`,
      `secret-in-url ${otherHost} sig`,
      'secret-in-page pem-private-key',
      'server-disclosure x-powered-by',
    ].sort();

  it('a run writes no part of a planted secret beyond its first 4 characters', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['run'], { cwd });
    const { dir, report } = await latestRun(cwd);

    // positive controls: the secrets were seen, by this check and by the console check, and the URLs really left the page
    expect(ruleTargets(report)).toEqual(expectedRules());
    expect(securityOf(report).find((f) => subjectOf(f) === 'aws-access-key-id')?.message).toBe('secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED');
    expect(report.findings.some((f: ReportFinding) => f.source === 'console' && f.message.includes('AKIA…REDACTED'))).toBe(true);
    expect(other.requests.some((q) => q.url.includes(MARK.encodedJwt.join('%2E')))).toBe(true);
    expect(other.requests.some((q) => q.url.includes(MARK.partly.join('')))).toBe(true);
    expect(report.findings.some((f: ReportFinding) => f.source === 'console' && f.message.endsWith('...'))).toBe(true); // the long line was cut

    const files = await textFiles(dir);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['report.json', 'report.html', 'summary.md', 'junit.xml']));
    // positive control: the request logs inside the copy to send were unpacked and are searched too
    expect(Object.keys(files).some((name) => name.includes('!requests/'))).toBe(true);
    // positive control: the request log did record the URL that carried the encoded marker
    expect(Object.entries(files).some(([name, text]) => name.startsWith('requests/') && text.includes('/pixel.png?payload='))).toBe(true);
    expectNoTail({ ...files, stdout: r.stdout, stderr: r.stderr });
  });

  it('a baseline file, and the run that writes it, hold none either', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['baseline'], { cwd });
    const files = { ...(await textFiles(join(cwd, '.smokejumper'))), ...(await textFiles(join(cwd, 'smokejumper'))) };
    // positive control: the findings that name the secrets were recorded
    expect(files['baseline.json']).toContain('AKIA…REDACTED');
    expectNoTail({ ...files, stdout: r.stdout, stderr: r.stderr });
  });

  it('a verbose crawl prints none either', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['crawl', site.url, '--verbose'], { cwd });
    const { dir, report } = await latestRun(cwd);
    expect(ruleTargets(report)).toEqual(expectedRules());
    expectNoTail({ ...(await textFiles(dir)), stdout: r.stdout, stderr: r.stderr });
  });
});

describe('the security check in a run', () => {
  let site: TestServer;
  let plain: TestServer;
  // a sign-in form built by script: the header findings are reported only for a run with something to protect
  const SIGN_IN = page(
    `<p>Nothing wrong here.</p><div id="in"></div><script>document.getElementById('in').innerHTML = '<label>Password <input type="password" name="password"></label>';</script>`,
  );
  beforeAll(async () => {
    site = await startServer({
      documentHeaders: false,
      routes: {
        '/': respond.html(SIGN_IN),
        '/b': respond.html(SIGN_IN),
        '/powered': (req, res) => (res.setHeader('x-powered-by', 'Express'), respond.html(SIGN_IN)(req, res)),
      },
    });
    plain = await startServer({ documentHeaders: false, routes: { '/': respond.html(CLEAN_PAGE) } });
  });
  afterAll(async () => {
    await site.close();
    await plain.close();
  });

  const HEADERS = ['content-security-policy', 'frame-protection', 'referrer-policy', 'x-content-type-options'];

  async function run(cwd: string, args: string[] = []) {
    const r = await runCli(['run', ...args], { cwd });
    return { ...r, ...(await latestRun(cwd)) };
  }

  it('a run whose only findings are security findings exits 0, and JUnit has no failure', async () => {
    const { code, dir, report } = await run(await project(site.url));
    expect(code).toBe(0);
    expect(report.findings.map((f: ReportFinding) => [f.source, f.gating])).toEqual(HEADERS.map(() => ['security', false]));
    expect(await readFile(join(dir, 'junit.xml'), 'utf8')).not.toContain('<failure');
  });

  it('a run of pages with nothing to protect has no header finding, and says it did not look', async () => {
    const { code, report } = await run(await project(plain.url));
    expect(code).toBe(0);
    expect(report.findings).toEqual([]);
    expect(report.run.looked.rulesOff).toContain('missing-headers');
    expect(report.warnings).toContain('security: no header was judged: no page of this run, as it loaded, had a password field, a field for personal or payment data, a form that posts more than a search or a newsletter sign-up, or a session or sign-in cookie, outside frames, or the address of a sign-in');
  });

  it('checks.security.enabled: false runs without the check', async () => {
    const { code, report } = await run(await project(site.url, ['/'], { checks: { security: { enabled: false } } }));
    expect(code).toBe(0);
    expect(report.findings).toEqual([]);
  });

  it('checks.security.rules switches one rule off and leaves the others', async () => {
    const { report } = await run(await project(site.url, ['/powered'], { checks: { security: { rules: { 'missing-headers': false } } } }));
    expect(securityOf(report).map((f) => f.details?.ruleId)).toEqual(['server-disclosure']);
  });

  it('an unknown rule in the config is exit 2 and lists the accepted rules', async () => {
    const cwd = await project(site.url, ['/'], { checks: { security: { rules: { 'missing-header': false } } } });
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(
      'unknown config key "checks.security.rules.missing-header"; accepted keys: secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure',
    );
  });

  it('--dev-server does not ask for a CSP', async () => {
    const { report } = await run(await project(site.url), ['--dev-server']);
    expect(securityOf(report).map(subjectOf).sort()).toEqual(HEADERS.filter((h) => h !== 'content-security-policy'));
  });

  it('two runs give the same fingerprints, and one missing header on two routes is one group', async () => {
    const cwd = await project(site.url, ['/', '/b']);
    const first = securityOf((await run(cwd)).report);
    const second = securityOf((await run(cwd)).report);
    expect(second.map((f) => f.fingerprint).sort()).toEqual(first.map((f) => f.fingerprint).sort());

    const referrer = second.filter((f) => subjectOf(f) === 'referrer-policy');
    expect(referrer.map((f) => f.route).sort()).toEqual(['/', '/b']);
    expect(new Set(referrer.map((f) => f.groupKey)).size).toBe(1);
    expect(new Set(referrer.map((f) => f.fingerprint)).size).toBe(2);
  });

  it('a baseline records security findings, and a later run shows them as baseline', async () => {
    const cwd = await project(site.url);
    expect(securityOf((await run(cwd)).report).map((f) => f.status)).toEqual(HEADERS.map(() => 'new'));
    expect((await runCli(['baseline'], { cwd })).code).toBe(0);
    expect(securityOf((await run(cwd)).report).map((f) => f.status)).toEqual(HEADERS.map(() => 'baseline'));
  });
});
