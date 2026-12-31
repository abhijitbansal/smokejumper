// Which way each setting of the config changes what a run looks at or how strictly it judges (D419). One row for every key of
// `CONFIG_REFERENCE`, held to it by a test, so that a new setting cannot be forgotten.

/**
 * - `added-less`: an entry more means less is looked at; `removed-less`: an entry fewer does.
 * - `added-softer`: an entry more means findings are judged more softly; `removed-softer`: an entry fewer does.
 * - `lower-less`: a lower number looks at less. `higher-softer`: a higher number reports less.
 * - `off-softer`: turning it off stops findings failing a run. `off-less`: turning it off stops a look.
 * - `listed`: only listed among the settings that differ: it has no direction, or what it changes is told another way (screen
 *   sizes, checks and rules are read from what each run recorded it did).
 */
export type Direction = 'added-less' | 'removed-less' | 'added-softer' | 'removed-softer' |'lower-less' | 'higher-softer' | 'off-softer' | 'off-less' | 'listed';

const listed = (...keys: string[]): Array<[string, Direction]> => keys.map((key) => [key, 'listed']);
const higherSofter = (...keys: string[]): Array<[string, Direction]> => keys.map((key) => [`perf.${key}`, 'higher-softer']);

const RULES = ['secret-in-url', 'secret-in-page', 'mixed-content', 'cookie-flags', 'missing-headers', 'open-cors', 'server-disclosure'];

export const SETTING_DIRECTIONS: Readonly<Record<string, Direction>> = Object.fromEntries([
  ['exclude', 'added-less'],
  ['crawl.exclude', 'added-less'],
  ['crawl.excludeQuery', 'added-less'],
  ['perf.longRequests', 'added-less'],
  ['apiOrigins', 'removed-less'],
  ['colorSchemes', 'removed-less'],
  ['ignore', 'added-softer'],
  ['loginPaths', 'removed-softer'],
  ['crawl.maxPages', 'lower-less'],
  ['checks.a11y.gate', 'off-softer'],
  ['perf.gateBudgets', 'off-softer'],
  ['model.judge', 'off-less'],
  ...higherSofter(
    'oversizedImageRatio', 'oversizedImageMinKb', 'uncompressedTextMinKb', 'largeJsKb', 'heavyPageKb', 'slowApiMs',
    'renderBlockingCssKb', 'lazyImageMinKb', 'unusedJsPercent', 'unusedJsMinKb', 'slowWarnMs', 'slowFailMs',
  ),
  ...listed(
    'baseURL', 'framework', 'specsDir', 'viewports', 'auth', 'http.headers', 'http.credentials', 'http.ignoreHTTPSErrors',
    'app.version', 'model.baseURL', 'model.name', 'model.planner', 'model.apiKeyEnv', 'model.pricing', 'cache.dir', 'budget.maxUsdPerRun',
    'budget.maxMinutes', 'crawl.sameOrigin', 'crawl.auth', 'baseline.file', 'impact.ignore', 'impact.global', 'capture.fullPage', 'capture.hide', 'crawl.robots',
    'checks.security.enabled', 'lighthouse.enabled', 'lighthouse.formFactor', 'logs.keep', 'runsDir', 'runIdHost', 'concurrency', 'review.instructions',
  ),
  ...listed(...RULES.map((rule) => `checks.security.rules.${rule}`)),
  // what CI switched off is read from the run too: `looked.off` and `run.ci`
  ...listed('ci.test', 'ci.gate', 'ci.checks', 'ci.scope', 'ci.ai', 'ci.app.start', 'ci.app.serve', 'ci.app.url', 'ci.app.waitSeconds'),
  // which checks ran is read from what each run recorded it did, as above
  ...listed(...['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links', 'vitals', 'perf', 'layout', 'content', 'page-basics', 'outside-links', 'keyboard'].map((id) => `checks.${id}.enabled`)),
] as Array<[string, Direction]>);
