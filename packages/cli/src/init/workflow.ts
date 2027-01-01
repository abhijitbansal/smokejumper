/**
 * The GitHub workflow of `init --ci` (D612, D683). It runs on `pull_request`, never `pull_request_target`, or on a push to the default
 * branch: the job builds and starts the code of the change, so it gets no more than reading the repository and, on a pull request,
 * writing one comment, and a fork gets no secret. What the job does is in the config. No `run:` holds an expression, and every
 * command comes from a fixed set.
 */
import type { Project } from './workflow-project';

export const WORKFLOW_FILE = '.github/workflows/smokejumper.yml';

/** The actions the workflow uses, pinned as this repository pins them (D153). test/init-ci.test.ts holds them equal to ci.yml. */
const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4';
const SETUP_PNPM = 'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1 # v4';
const NODE = '24';

/** When the job runs. For a push: the branch, and why its name was not read when it was not. */
export type Trigger = { on: 'pull_request' } | { on: 'push'; branch: string; assumed: string | null };

export interface WorkflowInput {
  version: string;
  project: Project;
  /** why `ci.app` of the config still has to be filled in, and in which file; null when it is there or its lines were printed */
  noApp: { config: string; why: string } | null;
  trigger: Trigger;
  /** the variables of the sign-in, and whether their lines are on */
  login: { names: string[]; live: boolean };
}

export interface Workflow {
  text: string;
  /** what the workflow cannot work without, and what `init` could not tell */
  fillIn: string[];
  /** what `init` read but the user should look at */
  check: string[];
  /** what the user should know */
  notes: string[];
}

interface Parts extends Workflow {
  lines: string[];
}

const quoted = (value: string): string => JSON.stringify(value);

/** A step that fails at once, with the line to fill in named: an empty or guessed command would fail later and say less. */
function failingStep(parts: Parts, what: string, why: string, then: string): void {
  parts.fillIn.push(`${what}: ${why}`);
  parts.lines.push(`      # FILL IN: ${why}. ${then}.`, `      - run: echo 'smokejumper - fill in ${what}' && exit 1`);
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
    failingStep(parts, `the install command`, project.unknownInstall, 'Replace this step');
    return;
  }
  const install = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: `yarn install ${project.berry ? '--immutable' : '--frozen-lockfile'}`, bun: 'bun install --frozen-lockfile' };
  run(parts, install[project.manager], project.installDir);
}

/** The `env:` of the step, and not of the job, so that the install and the build of the project do not see it. */
const envLines = (names: readonly string[]): string[] => ['env:', ...names.map((name) => `  ${name}: \${{ secrets.${name} }}`)];

/** The lines of the login as they stand on the step of the Action, for a workflow that `init` does not change. */
export const loginToAdd = (names: readonly string[]): string[] => envLines(names).map((line) => `        ${line}`);

function loginLines({ names, live }: WorkflowInput['login']): string[] {
  const lines = envLines(names);
  if (live) return ['        # the login of the app, for the script in auth of the config: always a secret, never the value itself', ...lines.map((line) => `        ${line}`)];
  return ['        # the login of the app: switch these lines on when crawl.auth or an approved spec uses a sign-in, and create the secrets', ...lines.map((line) => `        # ${line}`)];
}

/** Only the inputs that the config does not know, at their defaults: one that the config knows would win over it (D682, D706). */
function actionStep(parts: Parts, { version, project, login }: WorkflowInput): void {
  parts.lines.push(
    `      - uses: abhijitbansal/smokejumper/action@v${version}`,
    ...loginLines(login),
    '        with:',
    '          # the folder of the config',
    `          working-directory: ${quoted(project.appDir === '' ? '.' : project.appDir)}`,
    '          # a trace holds cookies and authorization headers',
    "          upload-traces: 'false'",
    '          # in a public repository others can download the screenshots of a signed-in run',
    "          upload-signed-in: 'false'",
    '          # days that the uploaded run is kept',
    "          retention-days: '7'",
    '          # used only when ci.ai is on: create the repository secret SMOKEJUMPER_API_KEY. A fork gets no secret.',
    '          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }}',
  );
}

/** What starts the job and what it may do. A push writes no comment, so it may only read. */
function triggerLines(trigger: Trigger): string[] {
  if (trigger.on === 'pull_request') {
    return ['on:', '  pull_request:', '', 'permissions:', '  contents: read', '  # for the one comment on the pull request', '  pull-requests: write'];
  }
  const mark = trigger.assumed === null ? '' : `  # CHECK: ${trigger.assumed}`;
  return ['on:', '  push:', `    branches: [${quoted(trigger.branch)}]${mark}`, '', 'permissions:', '  contents: read'];
}

const head = (version: string, trigger: Trigger): string[] => [
  `# Written by \`smokejumper init --ci\` (smokejumper ${version}). ${trigger.on === 'push' ? 'Each push to the branch below' : 'Each pull request'} gets the run that the \`ci\` block of`,
  '# smokejumper.config.yaml describes: https://github.com/abhijitbansal/smokejumper/blob/main/docs/action.md',
  'name: smokejumper',
  '',
  ...triggerLines(trigger),
  '',
  'concurrency:',
  '  group: smokejumper-${{ github.ref }}',
  '  cancel-in-progress: true',
  '',
  'jobs:',
  '  smokejumper:',
  '    # the Action is tested on ubuntu-latest, which has what Chromium needs',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 15',
  '    steps:',
  `      - uses: ${CHECKOUT}`,
  '        with:',
  ...(trigger.on === 'push' ? [] : ['          # the history is what the pull request is compared with', '          fetch-depth: 0']),
  '          persist-credentials: false',
];

/** The steps that make the app ready. Plain files in a repository that has no smokejumper need none. */
function buildSteps(parts: Parts, project: Project): void {
  if (!project.hasManifest && !project.listsSmokejumper) {
    parts.lines.push('      # no package.json: nothing to install and nothing to build');
    return;
  }
  installSteps(parts, project);
  if (project.scripts.build) run(parts, `${project.manager} run build`, project.appDir);
  else parts.lines.push('      # package.json has no build script');
}

export function renderWorkflow(input: WorkflowInput): Workflow {
  const { project, trigger, noApp, version } = input;
  const parts: Parts = { lines: head(version, trigger), fillIn: project.listsSmokejumper ? [...project.lacking] : [], check: [], notes: [], text: '' };
  if (trigger.on === 'push' && trigger.assumed !== null) parts.check.push(`the branch in the workflow: ${trigger.assumed}`);
  if (!project.listsSmokejumper) parts.notes.push(`the project does not list smokejumper, so the Action brings its own copy of ${version}`);
  nodeSteps(parts, project);
  buildSteps(parts, project);
  if (noApp !== null) failingStep(parts, `ci.app in ${noApp.config}`, noApp.why, 'Then delete this step');
  actionStep(parts, input);
  return { text: `${parts.lines.join('\n')}\n`, fillIn: parts.fillIn, check: parts.check, notes: parts.notes };
}
