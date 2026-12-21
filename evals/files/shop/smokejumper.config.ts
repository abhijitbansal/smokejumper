// smokejumper config. Every setting is shown below, at its default and commented out.
// To change one, remove the `// ` in front of its line.
// A setting inside a block needs the block's first and last line too.
// A setting with no default is marked Example, and its line has a second `// `: remove that one too.
// Keep a secret in an environment variable, never in this file.
// The import is type-only, so Node erases it and this file loads with nothing installed.
// Install smokejumper in the project to get type checks in your editor.
// Every setting is explained in docs/config.md of the smokejumper repository.
import type { SmokejumperConfig } from 'smokejumper';

export default {
  // The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3188',
  // Impact-map adapter for `smokejumper run --changed`: nextjs-app, astro, vite or generic.
  framework: 'nextjs-app',
  // Specs that set `auth: user` use .auth/user.json (git-ignored). The setup script signs in to make it;
  // or delete `setup` and run `npx smokejumper auth from-chrome user` to copy the sign-in from your Chrome.
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },

  // The folder that holds the spec files.
  // specsDir: 'smokejumper/specs',

  // The widths in pixels that every page is checked at.
  // viewports: [375, 768, 1440],

  // Paths that mean the app sent the page to sign in.
  // loginPaths: [
  //   '**/login',
  //   '**/log-in',
  //   '**/signin',
  //   '**/sign-in',
  //   '**/sign_in',
  //   '/auth',
  //   '/auth/**',
  //   '/api/auth/signin/**',
  // ],

  // http: {
  //   // Example. Headers for a protected preview. Set the variable first, or every command exits 2.
  //   // headers: { 'x-vercel-protection-bypass': process.env.PREVIEW_BYPASS ?? '' },
  //   // Example. HTTP basic auth, offered to the origin of the page when it answers 401.
  //   // credentials: { username: 'ci', password: process.env.PREVIEW_PASSWORD ?? '' },
  //   // Accept a certificate the browser does not trust, for a preview with a self-signed one.
  //   ignoreHTTPSErrors: false,
  // },

  // Origins of an API on another host: a failed request to one is a finding, as on the origin of the page.
  // apiOrigins: [],

  // app: {
  //   // Example. The version of the app under test, as you name it.
  //   // version: '1.4.2',
  // },

  // model: {
  //   // The endpoint of the model provider (any OpenAI-compatible one).
  //   baseURL: 'https://api.anthropic.com/v1',
  //   // The model that resolves flow steps and judges invariants.
  //   name: 'claude-haiku-5-5',
  //   // The model that drafts specs for plan.
  //   planner: 'claude-sonnet-5-5',
  //   // The environment variable that holds the model key; never the key.
  //   apiKeyEnv: 'SMOKEJUMPER_API_KEY',
  //   // Whether the model judges invariants: off, or advisory.
  //   judge: 'advisory',
  //   // Example. US dollars per million tokens for a model the built-in prices lack.
  //   // pricing: { 'my-model': { inputPerMTok: 1, outputPerMTok: 5 } },
  // },

  // cache: {
  //   // The folder of the action cache.
  //   dir: '.smokejumper/cache',
  // },

  // budget: {
  //   // The most US dollars of model calls one run may spend.
  //   maxUsdPerRun: 0.5,
  //   // The most minutes one run may take.
  //   maxMinutes: 10,
  // },

  // crawl: {
  //   // The most pages a crawl visits (1 to 1000).
  //   maxPages: 50,
  //   // A crawl follows links on the origin of its start address only.
  //   sameOrigin: true,
  //   // Path globs a crawl does not visit.
  //   exclude: [],
  //   // Example. The saved sign-in that every crawled page is requested with.
  //   // auth: 'user',
  // },

  // baseline: {
  //   // The file that holds the findings you accepted.
  //   file: 'smokejumper/baseline.json',
  // },

  // impact: {
  //   // Changed files that never select a spec.
  //   ignore: [],
  //   // Changed files that select every spec.
  //   global: [],
  // },

  // capture: {
  //   // Save a full-page screenshot with each page pass.
  //   fullPage: true,
  // },

  // checks: {
  //   security: {
  //     // Run the security check at all.
  //     enabled: true,
  //     rules: {
  //       // A request URL that carries a secret.
  //       'secret-in-url': true,
  //       // A secret in the page text or the console.
  //       'secret-in-page': true,
  //       // An https page that loads or posts to plain http.
  //       'mixed-content': true,
  //       // A cookie set without Secure, HttpOnly or SameSite.
  //       'cookie-flags': true,
  //       // A document response without a security header.
  //       'missing-headers': true,
  //       // An API that answers any origin, with credentials.
  //       'open-cors': true,
  //       // A response header that names the server software.
  //       'server-disclosure': true,
  //     },
  //   },
  // },

  perf: {
  //   // An image is oversized above this many times the pixels it is shown at.
  //   oversizedImageRatio: 4,
  //   // An image under this many KB is never oversized.
  //   oversizedImageMinKb: 50,
  //   // A text file over this many KB should be compressed.
  //   uncompressedTextMinKb: 10,
  //   // A script over this many KB is large.
  //   largeJsKb: 300,
  //   // A page over this many KB of transfer is heavy.
  //   heavyPageKb: 3072,
  //   // An API call over this many ms is slow.
  //   slowApiMs: 1000,
  //   // A blocking stylesheet counts above this many KB.
  //   renderBlockingCssKb: 20,
  //   // An image over this many KB should load lazily.
  //   lazyImageMinKb: 10,
  //   // A script is flagged when this share of it is unused (up to 100).
  //   unusedJsPercent: 60,
  //   // The unused bytes of a flagged script exceed this many KB.
  //   unusedJsMinKb: 250,
  //   // A page load or request over this many ms warns.
  //   slowWarnMs: 5000,
  //   // A page load or request over this many ms fails the run.
    slowFailMs: 10000,
  //   // A budget finding of an approved spec fails the run.
  //   gateBudgets: false,
  //   // Path globs of requests meant to be long, such as polling.
  //   longRequests: [],
  },

  // lighthouse: {
  //   // Run Lighthouse on each route after the checks.
  //   enabled: false,
  //   // The form factor of Lighthouse: mobile or desktop.
  //   formFactor: 'mobile',
  // },

  // logs: {
  //   // How many run log files stay after a command ends (0 to 10000).
  //   keep: 200,
  // },

  // The folder that holds the runs.
  // runsDir: '.smokejumper/runs',

  // Put the short name of this computer in a run id.
  // runIdHost: true,

  // Example. How many pages are checked at once; the default follows the CPU count (2 to 8).
  // // concurrency: 4,
} satisfies SmokejumperConfig;
