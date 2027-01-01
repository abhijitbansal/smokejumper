import { checkKeys, CI_APP_KEYS, DEFAULT_EXCLUDE_QUERY, DEFAULT_LOGIN_PATHS, NESTED_KEYS, TOP_KEYS, type ConfigCheckId } from './config';
import { DEFAULT_PERF } from './perf';
import { DEFAULT_VIEWPORTS } from './screens';
import { SECURITY_RULES, type SecurityRuleId } from './security';

/**
 * How a report may show a setting (v0.4 design, section 3). `value`: the setting as JSON text. `names`: names only
 * (`http.headers` gives header names, `auth` gives sign-in names). `path`: relative to the config's folder when it is
 * inside it, else `outside the project`. `origin`: only the origin of an address. `set`: only that it is set.
 */
export type ConfigReportMode = 'value' | 'names' | 'path' | 'origin' | 'set';

/**
 * What a crawl of another site may store of a setting. `same`: as `report` says. `count`: how many entries, never the entries
 * (a list of path globs is a project's private route names). `none`: nothing.
 */
export type ConfigElsewhereMode = 'same' | 'count' | 'none';

export interface ConfigRow {
  /** Dotted path of the setting. A record (`auth`, `http.headers`, `model.pricing`) and an object with fixed keys (`http.credentials`) are one row. */
  path: string;
  /** The first segment of `path`: the block of the file the setting belongs to. */
  section: string;
  /** One line that says what the setting does. */
  doc: string;
  report: ConfigReportMode;
  elsewhere: ConfigElsewhereMode;
  /** What `resolveConfig` gives when the key is left out. Absent for a row with `noDefault`. */
  default?: unknown;
  /** The setting has no fixed default: it is detected, depends on the machine, or is an example that must not be on by default. */
  noDefault?: true;
  /** A value for the template when the setting has no fixed default, as data. A secret in it is always a `${NAME}` reference. */
  example?: unknown;
}

type Extra = Pick<ConfigRow, 'default' | 'noDefault' | 'example'>;

function row(path: string, report: ConfigReportMode, elsewhere: ConfigElsewhereMode, doc: string, extra: Extra): ConfigRow {
  return { path, section: path.split('.')[0] as string, doc, report, elsewhere, ...extra };
}

/** A row of the audit thresholds of `perf`, whose defaults are the ones the check reads (`DEFAULT_PERF`). */
const perfThreshold = (key: keyof typeof DEFAULT_PERF, doc: string): ConfigRow => row(`perf.${key}`, 'value', 'same', doc, { default: DEFAULT_PERF[key] });

const securityRule = (rule: SecurityRuleId, doc: string): ConfigRow => row(`checks.security.rules.${rule}`, 'value', 'same', doc, { default: true });

/** The switch of one check: `checks.<id>.enabled`. */
const checkSwitch = (id: ConfigCheckId, doc: string): ConfigRow => row(`checks.${id}.enabled`, 'value', 'same', doc, { default: true });

/**
 * One row for every setting a config accepts, in file order (the order of `TOP_KEYS` and `NESTED_KEYS`): the template of `init`,
 * the config that a report stores and a test all read it. A test holds it to the key lists the loader checks a config with and
 * to the defaults `resolveConfig` gives, so a setting added to the loader without a row fails it.
 */
export const CONFIG_REFERENCE: readonly ConfigRow[] = [
  row('baseURL', 'origin', 'none', 'The address of the app under test.', { noDefault: true, example: 'http://localhost:3000' }),
  row('framework', 'value', 'none', 'The framework of the app: it picks how a changed file maps to routes.', { default: 'generic' }),
  row('specsDir', 'path', 'none', 'The folder that holds the spec files.', { default: 'smokejumper/specs' }),
  row('viewports', 'value', 'same', 'The screens every page is checked at: names, widths in pixels, or a name with a width and a height or ratio.', { default: [...DEFAULT_VIEWPORTS] }),
  row('colorSchemes', 'value', 'same', 'The schemes every page is checked in: light, dark or both. Beside light, dark runs at the end screens only.', { default: ['light'] }),
  row('exclude', 'value', 'count', 'Path globs that no command visits or checks.', { default: [] }),
  row('ignore', 'value', 'none', 'Findings to list as ignored, each with a check, a reason and a rule, route or match.', { default: [] }),
  row('auth', 'names', 'none', 'Saved sign-ins by name: a state file, an optional script that makes it, and the variables that the script reads.', {
    noDefault: true,
    example: { admin: { storageState: 'smokejumper/auth/admin.json', setup: 'smokejumper/auth/admin-setup.mjs', env: ['ADMIN_EMAIL', 'ADMIN_PASSWORD'] } },
  }),
  row('loginPaths', 'value', 'count', 'Paths that mean the app sent the page to sign in.', { default: [...DEFAULT_LOGIN_PATHS] }),
  row('http.headers', 'names', 'none', 'Headers for a protected preview. Set the variable first, or every command exits 2.', {
    noDefault: true,
    example: { 'x-vercel-protection-bypass': '${PREVIEW_BYPASS}' },
  }),
  row('http.credentials', 'set', 'none', 'HTTP basic auth, offered to the origin of the page when it answers 401.', {
    noDefault: true,
    example: { username: 'ci', password: '${PREVIEW_PASSWORD}' },
  }),
  row('http.ignoreHTTPSErrors', 'value', 'none', 'Accept a certificate the browser does not trust, for a preview with a self-signed one.', { default: false }),
  row('apiOrigins', 'value', 'none', 'Origins of an API on another host: a failed request to one is a finding, as on the origin of the page.', { default: [] }),
  row('app.version', 'value', 'none', 'The version of the app under test, as you name it.', { noDefault: true, example: '1.4.2' }),
  row('model.baseURL', 'origin', 'none', 'The endpoint of the model provider (any OpenAI-compatible one).', { default: 'https://api.anthropic.com/v1' }),
  row('model.name', 'value', 'none', 'The model that resolves flow steps and judges invariants.', { default: 'claude-haiku-5-5' }),
  row('model.planner', 'value', 'none', 'The model that drafts specs for plan.', { default: 'claude-sonnet-5-5' }),
  row('model.apiKeyEnv', 'value', 'none', 'The environment variable that holds the model key; never the key.', { default: 'SMOKEJUMPER_API_KEY' }),
  row('model.judge', 'value', 'same', 'Whether the model judges invariants: off, or advisory.', { default: 'advisory' }),
  row('model.pricing', 'set', 'none', 'US dollars per million tokens for a model the built-in prices lack.', {
    noDefault: true,
    example: { 'my-model': { inputPerMTok: 1, outputPerMTok: 5 } },
  }),
  row('cache.dir', 'path', 'none', 'The folder of the action cache.', { default: '.smokejumper/cache' }),
  row('budget.maxUsdPerRun', 'value', 'same', 'The most US dollars of model calls one run may spend.', { default: 0.5 }),
  row('budget.maxMinutes', 'value', 'same', 'The most minutes one run may take.', { default: 10 }),
  row('crawl.maxPages', 'value', 'same', 'The most pages a crawl visits (1 to 1000).', { default: 50 }),
  row('crawl.sameOrigin', 'value', 'same', 'A crawl follows links on the origin of its start address only.', { default: true }),
  row('crawl.exclude', 'value', 'count', 'Path globs a crawl does not visit.', { default: [] }),
  row('crawl.excludeQuery', 'value', 'count', 'Query parameters, as name or name=value: no link with one is visited or checked, in any command.', { default: [...DEFAULT_EXCLUDE_QUERY] }),
  row('crawl.robots', 'value', 'same', 'Whether a crawl obeys robots.txt: auto (only for a site that is not your baseURL), respect or ignore.', { default: 'auto' }),
  row('crawl.auth', 'names', 'none', 'The saved sign-in that every crawled page is requested with.', { noDefault: true, example: 'admin' }),
  row('baseline.file', 'path', 'none', 'The file that holds the findings you accepted.', { default: 'smokejumper/baseline.json' }),
  row('impact.ignore', 'value', 'none', 'Changed files that never select a spec.', { default: [] }),
  row('impact.global', 'value', 'none', 'Changed files that select every spec.', { default: [] }),
  row('capture.fullPage', 'value', 'same', 'Save a full-page screenshot with each page pass.', { default: true }),
  row('capture.hide', 'value', 'none', 'CSS selectors of boxes, such as a cookie notice, to leave out of the full-page pictures.', { default: [] }),
  checkSwitch('overflow', 'Run the overflow check: a page that scrolls sideways, and clipped text.'),
  checkSwitch('duplicate-requests', 'Run the duplicate-requests check: the same request sent twice.'),
  checkSwitch('console', 'Run the console check: console errors and uncaught exceptions.'),
  checkSwitch('failed-requests', 'Run the failed-requests check: error statuses and network failures.'),
  checkSwitch('a11y', 'Run the accessibility check (axe).'),
  row('checks.a11y.gate', 'value', 'same', 'A critical or serious accessibility violation fails the run.', { default: false }),
  checkSwitch('broken-links', 'Run the broken-links check: a link of a page that answers an error.'),
  checkSwitch('vitals', 'Record the web vitals of each page.'),
  checkSwitch('perf', 'Run the perf check: speed tips, slow loads and requests, and the budgets of a spec.'),
  checkSwitch('security', 'Run the security check at all.'),
  securityRule('secret-in-url', 'A request URL that carries a secret.'),
  securityRule('secret-in-page', 'A secret in the page text or the console.'),
  securityRule('mixed-content', 'An https page that loads or posts to plain http.'),
  securityRule('cookie-flags', 'A cookie set without Secure, HttpOnly or SameSite.'),
  securityRule('missing-headers', 'A document response without a security header.'),
  securityRule('open-cors', 'An API that answers any origin, with credentials.'),
  securityRule('server-disclosure', 'A response header that names the server software.'),
  checkSwitch('layout', 'Run the layout check: covered, spilling and empty content.'),
  checkSwitch('content', 'Run the content check: values that are missing, placeholder text, translation keys and loaders that never stop.'),
  checkSwitch('page-basics', 'Run the page-basics check: title, description, language, icon and link preview.'),
  row('checks.outside-links.enabled', 'value', 'same', 'Check links to other sites. Unset: off for a local or private-network app; true turns it on.', { noDefault: true, example: true }),
  checkSwitch('keyboard', 'Run the keyboard check: controls Tab cannot reach, focus that cannot be seen, focus traps.'),
  perfThreshold('oversizedImageRatio', 'An image is oversized above this many times the pixels it is shown at.'),
  perfThreshold('oversizedImageMinKb', 'An image under this many KB is never oversized.'),
  perfThreshold('uncompressedTextMinKb', 'A text file over this many KB should be compressed.'),
  perfThreshold('largeJsKb', 'A script over this many KB is large.'),
  perfThreshold('heavyPageKb', 'A page over this many KB of transfer is heavy.'),
  perfThreshold('slowApiMs', 'An API call over this many ms is slow.'),
  perfThreshold('renderBlockingCssKb', 'A blocking stylesheet counts above this many KB.'),
  perfThreshold('lazyImageMinKb', 'An image over this many KB should load lazily.'),
  perfThreshold('unusedJsPercent', 'A script is flagged when this share of it is unused (up to 100).'),
  perfThreshold('unusedJsMinKb', 'The unused bytes of a flagged script exceed this many KB.'),
  perfThreshold('slowWarnMs', 'A page load or request over this many ms warns.'),
  perfThreshold('slowFailMs', 'A page load (twice in a row) or request over this many ms fails the run.'),
  row('perf.gateBudgets', 'value', 'same', 'A budget finding of an approved spec fails the run.', { default: false }),
  row('perf.longRequests', 'value', 'count', 'Path globs of requests meant to be long, such as polling.', { default: [] }),
  row('lighthouse.enabled', 'value', 'same', 'Run Lighthouse on each route after the checks.', { default: false }),
  row('lighthouse.formFactor', 'value', 'same', 'The form factor of Lighthouse: mobile or desktop.', { default: 'mobile' }),
  row('review.instructions', 'value', 'none', 'Your own wishes for the AI review and the judge, in plain words (up to 10). No secrets: a model reads them.', { default: [] }),
  row('logs.keep', 'value', 'none','How many run log files stay after a command ends (0 to 10000).', { default: 200 }),
  row('runsDir', 'path', 'none', 'The folder that holds the runs.', { default: '.smokejumper/runs' }),
  row('runIdHost', 'value', 'none', 'Put your user name in a run id and a report file name (the key is named as in 0.3).', { default: true }),
  row('concurrency', 'value', 'same', 'How many pages are checked at once; the default follows the CPU count (2 to 8).', { noDefault: true, example: 4 }),
  row('ci.test', 'value', 'none', 'For smokejumper ci: auto (the specs when one is approved, else a crawl), specs, crawl or both.', { default: 'auto' }),
  row('ci.gate', 'value', 'none', 'For smokejumper ci: false reports only, so findings never fail the job.', { default: true }),
  row('ci.checks', 'value', 'none', 'In CI: all, or a list of check ids. It only narrows what checks.<id>.enabled leaves on.', { default: 'all' }),
  row('ci.scope', 'value', 'none', 'In CI: changed (the specs the pull request affects) or all.', { default: 'changed' }),
  row('ci.ai', 'value', 'none', 'In CI: off, or on to let the model run journeys and judge, with your own key.', { default: 'off' }),
  // a command may hold what its author should not have written there, so a report only says that it is set
  row('ci.app.start', 'set', 'none', 'For smokejumper ci: the command that starts the app, as you type it in a shell.', { noDefault: true, example: 'npm run preview' }),
  row('ci.app.serve', 'path', 'none', 'For smokejumper ci: a folder of ready pages to serve, instead of start.', { noDefault: true, example: 'dist' }),
  row('ci.app.url', 'origin', 'none', 'For smokejumper ci: the address to test when it is not baseURL.', { noDefault: true, example: 'http://localhost:4321' }),
  row('ci.app.waitSeconds', 'value', 'none', 'For smokejumper ci: how long the app may take to answer.', { default: 300 }),
];

/**
 * Every dotted path that takes a setting of its own, in file order, derived from the key lists the loader checks a config
 * with (`TOP_KEYS`, `NESTED_KEYS`, `checkKeys`, `SECURITY_RULES`) and never from `CONFIG_REFERENCE`. A record or an object
 * with fixed keys (`auth`, `http.headers`, `http.credentials`, `model.pricing`) is one path; `checks.security.rules.<rule>` is
 * one path for each rule.
 */
export function configLeafPaths(): string[] {
  return TOP_KEYS.flatMap((top) => {
    const nested = NESTED_KEYS[top];
    if (nested === undefined) return [top];
    return nested.flatMap((key) => {
      if (top === 'ci' && key === 'app') return CI_APP_KEYS.map((k) => `ci.app.${k}`);
      if (top !== 'checks') return [`${top}.${key}`];
      return checkKeys(key as ConfigCheckId).flatMap((k) => (k === 'rules' ? SECURITY_RULES.map((rule) => `checks.security.rules.${rule}`) : [`checks.${key}.${k}`]));
    });
  });
}
