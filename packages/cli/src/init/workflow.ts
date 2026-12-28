/**
 * The GitHub workflow of `init --ci` (D612). It runs on `pull_request` only, never `pull_request_target`: the job builds and
 * starts the code of the pull request, so it gets no more than reading the repository and writing one comment, and a fork gets
 * no secret. No `run:` holds an expression, and every command comes from a fixed set.
 */
import type { Project } from './workflow-project';

export const WORKFLOW_FILE = '.github/workflows/smokejumper.yml';

/** The actions the workflow uses, pinned as this repository pins them (D153). test/init-ci.test.ts holds them equal to ci.yml. */
const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4';
const SETUP_PNPM = 'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4';
const NODE = '24';

export interface WorkflowInput {
  version: string;
  project: Project;
  /** `baseURL` of the config, or null when the config could not be read */
  baseURL: string | null;
  /** `specsDir` and `runsDir` as the config says them; null when the config or the environment gives none to write */
  specsDir: string | null;
  runsDir: string | null;
}

export interface Workflow {
  text: string;
  /** what the workflow cannot work without, and what `init` could not tell */
  fillIn: string[];
  /** what `init` read but the user should look at */
  check: string[];
}

interface Parts extends Workflow {
  lines: string[];
}

const quoted = (value: string): string => JSON.stringify(value);

/** A step that fails at once, with the line to fill in named: an empty or guessed command would fail later and say less. */
function failingStep(parts: Parts, what: string, why: string): void {
  parts.fillIn.push(`the ${what}: ${why}`);
  parts.lines.push(`      # FILL IN: ${why}. Replace this step.`, `      - run: echo 'smokejumper - fill in the ${what} in ${WORKFLOW_FILE}' && exit 1`);
}

const run = (parts: Parts, command: string, dir: string): void => {
  parts.lines.push(`      - run: ${command}`, ...(dir === '' ? [] : [`        working-directory: ${quoted(dir)}`]));
};

function nodeSteps(parts: Parts, { node }: Project): void {
  parts.lines.push(`      - uses: ${SETUP_NODE}`, '        with:');
  if (node.file !== null) {
    parts.lines.push(`          node-version-file: ${quoted(node.file)}`);
    return;
  }
  if (node.tooOld !== null) parts.check.push(`the Node version: ${node.tooOld}, and smokejumper needs 22.18 or newer, so the workflow takes ${NODE}`);
  else parts.lines.push('          # the project names no Node version (.nvmrc or .node-version); smokejumper needs 22.18 or newer');
  parts.lines.push(`          node-version: ${NODE}`);
}

function installSteps(parts: Parts, project: Project): void {
  if (project.manager === 'pnpm') {
    parts.lines.push(`      - uses: ${SETUP_PNPM}`);
    if (project.pnpmManifestDir === null) {
      parts.fillIn.push('the pnpm version: package.json names none in "packageManager"');
      parts.lines.push('        with:', '          version:  # FILL IN: your pnpm version, such as 10');
    } else if (project.pnpmManifestDir !== '') {
      parts.lines.push('        with:', `          package_json_file: ${quoted(`${project.pnpmManifestDir}/package.json`)}`);
    }
  }
  if (project.berry) run(parts, 'corepack enable', '');
  if (project.unknownInstall !== null) {
    failingStep(parts, 'install command', project.unknownInstall);
    return;
  }
  const install = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: `yarn install ${project.berry ? '--immutable' : '--frozen-lockfile'}`, bun: 'bun install --frozen-lockfile' };
  run(parts, install[project.manager], project.installDir);
}

function startCommand({ manager, scripts }: Project): { command: string; script: string } | null {
  if (scripts.start !== null) return { command: `${manager} start`, script: scripts.start };
  if (scripts.preview !== null) return { command: `${manager} run preview`, script: scripts.preview };
  return null;
}

/** The port a script states, or else the one its tool takes by default. */
function portOf(script: string): { port: number; why: string } | null {
  const stated = /(?:^|\s)(?:(?:--port|-p)[= ]|PORT=)(\d{2,5})(?=\s|$)/.exec(script)?.[1];
  if (stated !== undefined) return { port: Number(stated), why: '' };
  const tools: ReadonlyArray<readonly [RegExp, number, string]> = [
    [/^next (?:start|dev)(?=\s|$)/, 3000, 'next'],
    [/^vite preview(?=\s|$)/, 4173, 'vite preview'],
    [/^astro (?:preview|dev)(?=\s|$)/, 4321, 'astro'],
    [/^vite(?: dev| serve)?(?=\s+-|\s*$)/, 5173, 'vite'],
  ];
  const found = tools.find(([pattern]) => pattern.test(script.trim()));
  return found === undefined ? null : { port: found[1], why: `${found[2]} serves ${found[1]} by default` };
}

/** `baseURL` of the config when it is an address on the runner itself: anything else is not the app this job starts. */
function localURL(baseURL: string | null): URL | null {
  if (baseURL === null || !URL.canParse(baseURL)) return null;
  const url = new URL(baseURL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return local && (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && url.search === '' ? url : null;
}

/** The address the started app answers on: from its script, else from the config, else left to fill in. */
function baseAddress(baseURL: string | null, script: string | null): { url: string; marker: 'check' | 'fill in' | null; why: string } {
  const config = localURL(baseURL);
  const found = script === null ? null : portOf(script);
  const path = config === null || config.pathname === '/' ? '' : config.pathname;
  if (found !== null) return { url: `http://localhost:${found.port}${path}`, marker: found.why === '' ? null : 'check', why: found.why };
  // origin and path only: a path is percent-encoded, a fragment is not, and `${{ }}` in the file would be evaluated by GitHub
  if (config !== null) {
    return { url: `${config.origin}${path}`, marker: 'check', why: 'taken from baseURL in smokejumper.config.yaml: is it where your start command serves?' };
  }
  return { url: 'http://localhost:3000', marker: 'fill in', why: 'the address your app answers on once it has started' };
}

/** A folder input of the Action, when the config names another one than the default: only a plain path in the repository is written. */
function folderInput(parts: Parts, name: 'specs-dir' | 'runs-dir', value: string | null): void {
  if (value === null || value === (name === 'specs-dir' ? 'smokejumper/specs' : '.smokejumper/runs')) return;
  if (/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(value) && !value.split('/').includes('..')) parts.lines.push(`          ${name}: ${quoted(value)}`);
  else parts.check.push(`${name}: set it to the folder your config names, from the folder of the app`);
}

function actionStep(parts: Parts, input: WorkflowInput, start: { command: string; script: string } | null): void {
  const address = baseAddress(input.baseURL, start?.script ?? null);
  if (address.marker === 'fill in') parts.fillIn.push(`base-url: ${address.why}`);
  if (address.marker === 'check') parts.check.push(`base-url: ${address.why}`);
  const mark = address.marker === null ? '' : `  # ${address.marker.toUpperCase()}: ${address.why}`;
  parts.lines.push(`      - uses: abhijitbansal/smokejumper/action@v${input.version}`, '        with:', `          base-url: ${address.url}${mark}`);
  parts.lines.push(start === null ? '          # start-command:  # FILL IN: the command that starts your app' : `          start-command: ${start.command}`);
  if (input.project.appDir !== '') parts.lines.push(`          working-directory: ${quoted(input.project.appDir)}`);
  folderInput(parts, 'specs-dir', input.specsDir);
  folderInput(parts, 'runs-dir', input.runsDir);
  parts.lines.push(
    '          # used only when ci.ai is on: create the repository secret SMOKEJUMPER_API_KEY. A fork gets no secret.',
    '          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }}',
  );
}

const head = (version: string): string[] => [
  `# Written by \`smokejumper init --ci\` (smokejumper ${version}). Each pull request gets the run that the \`ci\` block of`,
  '# smokejumper.config.yaml describes: https://github.com/abhijitbansal/smokejumper/blob/main/docs/action.md',
  'name: smokejumper',
  '',
  'on:',
  '  pull_request:',
  '',
  'permissions:',
  '  contents: read',
  '  # for the one comment on the pull request',
  '  pull-requests: write',
  '',
  'concurrency:',
  '  group: smokejumper-${{ github.ref }}',
  '  cancel-in-progress: true',
  '',
  'jobs:',
  '  smokejumper:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 15',
  '    steps:',
  `      - uses: ${CHECKOUT}`,
  '        with:',
  '          # the history is what `run --ci` compares the change with',
  '          fetch-depth: 0',
  '          persist-credentials: false',
];

export function renderWorkflow(input: WorkflowInput): Workflow {
  const { project } = input;
  const parts: Parts = { lines: head(input.version), fillIn: [...project.lacking], check: [], text: '' };
  if (!project.listsSmokejumper) parts.fillIn.push(`the dependency: npm install --save-dev smokejumper@${input.version} (the Action runs the one your project installs)`);
  nodeSteps(parts, project);
  installSteps(parts, project);
  if (project.scripts.build) run(parts, `${project.manager} run build`, project.appDir);
  else parts.lines.push('      # package.json has no build script');
  const start = startCommand(project);
  if (start === null) failingStep(parts, 'start command', 'package.json has no start or preview script');
  actionStep(parts, input, start);
  return { text: `${parts.lines.join('\n')}\n`, fillIn: parts.fillIn, check: parts.check };
}
