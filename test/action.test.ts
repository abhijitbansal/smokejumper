import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';
import { root, loadAction, step, referencedInputs, undeclaredInputs, expressionsInRunScripts, ACCEPTED_INPUTS, CLI_PLAYWRIGHT_VERSION, CACHE_SHA, UPLOAD_ARTIFACT_SHA, unpinnedUses, warningBoxes, type Step, type Action } from './action-shared';

describe('action.yml shape', () => {
  it('is a composite action', () => {
    const { action } = loadAction();
    expect(action.name).toBe('smokejumper');
    expect(action.description.length).toBeGreaterThan(0);
    expect(action.runs.using).toBe('composite');
  });

  it('declares exactly the inputs, with the required flag and defaults as specified', () => {
    const { action } = loadAction();
    expect(Object.keys(action.inputs).sort()).toEqual(ACCEPTED_INPUTS);
    for (const [name, input] of Object.entries(action.inputs)) {
      expect(input.description, `inputs.${name}.description`).toMatch(/\S/);
      if (input.default !== undefined) expect(typeof input.default, `inputs.${name}.default is a string`).toBe('string');
    }
    expect(action.inputs['base-url']).toMatchObject({ required: true });
    expect(action.inputs['base-url']?.default).toBeUndefined();
    const defaults = Object.fromEntries(Object.entries(action.inputs).map(([k, v]) => [k, v.default]));
    expect(defaults).toEqual({
      'base-url': undefined,
      'start-command': '',
      'base-ref': '${{ github.base_ref }}',
      mode: 'changed',
      'api-key': undefined,
      judge: 'false',
      'github-token': '${{ github.token }}',
      headers: undefined,
      'working-directory': '.',
      'specs-dir': 'smokejumper/specs',
      'runs-dir': '.smokejumper/runs',
      'wait-timeout': '300',
      'upload-traces': 'false',
      'retention-days': '7',
    });
    for (const name of ACCEPTED_INPUTS.filter((n) => n !== 'base-url')) {
      expect(action.inputs[name]?.required, `inputs.${name}.required`).not.toBe(true);
    }
  });

  it('declares every inputs.X it references, and references every input it declares', () => {
    const { raw } = loadAction();
    expect(undeclaredInputs(raw)).toEqual([]);
    expect(referencedInputs(raw)).toEqual(ACCEPTED_INPUTS);
  });

  it('the undeclared-input check fires on a step that uses an input nobody declared', () => {
    const bad = [
      'inputs:',
      '  base-url: { description: x, required: true }',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/upload-artifact@v4',
      "      with: { name: \"${{ inputs.artifact-name }}\", path: \"${{ inputs['base-url'] }}\" }",
      '    - if: inputs.verbose == true',
      '      run: echo hi',
      '      shell: bash',
    ].join('\n');
    expect(undeclaredInputs(bad)).toEqual(['artifact-name', 'verbose']);
  });

  it('runs steps in order: validate, restore the cache, start the app, restore and install Chromium, wait, run, stop the app, save, upload, comment, exit', () => {
    const { action } = loadAction();
    expect(action.runs.steps.map((s) => s.id)).toEqual([
      'validate',
      'cache',
      'start',
      'browser-cache',
      'browser',
      'browser-save',
      'wait',
      'run',
      'stop',
      'cache-save',
      'upload',
      'comment',
      'exit',
    ]);
    for (const s of action.runs.steps) {
      expect(s.name, `step ${s.id} has a name`).toMatch(/\S/);
      if (s.run !== undefined) expect(s.shell, `step ${s.id} declares shell: bash`).toBe('bash');
    }
  });

  it('pins every actions/* step to a full commit SHA, with the tag it was taken from in a comment', () => {
    const { raw, action } = loadAction();
    expect(unpinnedUses(action.runs.steps)).toEqual([]);
    const usesLines = raw.split('\n').filter((l) => /^\s*(- )?uses:/.test(l));
    expect(usesLines.map((l) => l.trim().replace(/^- /, ''))).toEqual([
      `uses: actions/cache/restore@${CACHE_SHA} # v4`,
      `uses: actions/cache/restore@${CACHE_SHA} # v4`,
      `uses: actions/cache/save@${CACHE_SHA} # v4`,
      `uses: actions/cache/save@${CACHE_SHA} # v4`,
      `uses: actions/upload-artifact@${UPLOAD_ARTIFACT_SHA} # v4`,
    ]);
  });

  it('the pin check fires on a tag, a branch and a short SHA', () => {
    const steps = [
      { uses: 'actions/cache/restore@v4' },
      { uses: 'actions/upload-artifact@main' },
      { uses: 'actions/cache/save@0057852' },
      { uses: `actions/cache/save@${CACHE_SHA}` },
      { run: 'echo hi' },
    ] as Step[];
    expect(unpinnedUses(steps)).toEqual(['actions/cache/restore@v4', 'actions/upload-artifact@main', 'actions/cache/save@0057852']);
  });

  it('runs project commands from working-directory', () => {
    const { action } = loadAction();
    for (const id of ['start', 'browser', 'run', 'comment']) {
      expect(step(action, id)['working-directory'], id).toBe('${{ inputs.working-directory }}');
    }
  });

  // GitHub expressions have no replace function, so a later job cannot derive the artifact name from run-id.
  it('exposes the exit code, the run id, the artifact name and the report path as outputs of the run step', () => {
    const { action } = loadAction() as { action: Action & { outputs?: Record<string, { description?: string; value?: string }> } };
    expect(Object.keys(action.outputs ?? {}).sort()).toEqual(['artifact-name', 'exit-code', 'report', 'run-id']);
    expect(Object.fromEntries(Object.entries(action.outputs ?? {}).map(([k, v]) => [k, v.value]))).toEqual({
      'exit-code': '${{ steps.run.outputs.exit-code }}',
      'run-id': '${{ steps.run.outputs.run-id }}',
      'artifact-name': '${{ steps.run.outputs.artifact-name }}',
      report: '${{ steps.run.outputs.report }}',
    });
    for (const [name, output] of Object.entries(action.outputs ?? {})) expect(output.description, `outputs.${name}.description`).toMatch(/\S/);
  });
});

describe('the Chromium install', () => {
  it('installs the Playwright version the CLI depends on, by exact version, so a pnpm or Yarn project needs no playwright of its own', () => {
    const { action } = loadAction();
    expect(CLI_PLAYWRIGHT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(step(action, 'browser').run?.trim()).toBe(`npx playwright@${CLI_PLAYWRIGHT_VERSION} install chromium`);
  });

  it('caches ~/.cache/ms-playwright under a key that carries the OS, the CPU architecture and the Playwright version, and saves it right after the install', () => {
    const { action } = loadAction();
    // the architecture is in the key because x64 and ARM64 jobs of one repo must not share browser binaries
    const key = `playwright-\${{ runner.os }}-\${{ runner.arch }}-${CLI_PLAYWRIGHT_VERSION}`;
    const restore = step(action, 'browser-cache');
    expect(restore.uses).toBe(`actions/cache/restore@${CACHE_SHA}`);
    expect(restore.with).toEqual({ path: '~/.cache/ms-playwright', key });
    const save = step(action, 'browser-save');
    expect(save.uses).toBe(`actions/cache/save@${CACHE_SHA}`);
    expect(save.with).toEqual({ path: '~/.cache/ms-playwright', key });
    // a cache hit is already stored under this key: saving it again would fail with "already exists"
    // only after a successful install (the default success()), never a half-installed browser folder
    expect(save.if).toBe("steps.browser-cache.outputs.cache-hit != 'true'");
    const order = action.runs.steps.map((s) => s.id);
    expect(order.indexOf('browser-cache')).toBeLessThan(order.indexOf('browser'));
    expect(order.indexOf('browser')).toBeLessThan(order.indexOf('browser-save'));
  });
});

describe('pull_request_target warning', () => {
  it.each([
    ['docs/action.md', join(root, 'docs', 'action.md')],
    ['action/README.md', join(root, 'action', 'README.md')],
  ])('%s has a warning box that forbids pull_request_target with code from a fork', (_name, file) => {
    const box = warningBoxes(readFileSync(file, 'utf8')).find((b) => b.includes('pull_request_target'));
    expect(box, 'a > [!WARNING] box that names pull_request_target').toBeDefined();
    expect(box).toMatch(/never|do not|don't/i);
    expect(box).toMatch(/fork/i);
    expect(box).toMatch(/secrets|write token|GITHUB_TOKEN/i);
  });

  it('the box finder fires on a plain paragraph and on a warning box about something else', () => {
    expect(warningBoxes('Never use pull_request_target with a fork.\n\n> **Note**\n> pull_request_target\n')).toEqual([]);
    const other = '> [!WARNING]\n> Keep your API key secret.\n\ntext after\n';
    expect(warningBoxes(other).find((b) => b.includes('pull_request_target'))).toBeUndefined();
    expect(warningBoxes('> [!WARNING]\n> Never run pull_request_target\n> with fork code.\n')).toEqual(['Never run pull_request_target with fork code.']);
  });
});

// docs/releasing.md tags each release before publish (v0.1.0, then v0.2.0), and those tags hold the untested action/
// folder (D196): an example that pinned the Action to one would point users at code that never ran on a runner.
describe('Action examples', () => {
  it.each([
    ['docs/action.md', join(root, 'docs', 'action.md')],
    ['action/README.md', join(root, 'action', 'README.md')],
  ])('%s pins no example to the v0.1.0 or v0.2.0 release tag and says a later tag will carry the tested Action', (_name, file) => {
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/smokejumper\/action@v0\.[12]\.0/);
    expect(text).toContain('smokejumper/action@<release-tag>');
    expect(text).toMatch(/first tested Action will ship under a later tag/);
  });
});

describe('script-injection guard', () => {
  it('no run script interpolates an expression; every value arrives through env', () => {
    const { action } = loadAction();
    expect(expressionsInRunScripts(action.runs.steps)).toEqual([]);
    const runSteps = action.runs.steps.filter((s) => s.run !== undefined);
    expect(runSteps.length).toBeGreaterThanOrEqual(5);
  });

  it('fires on a synthetic step that pastes inputs.* or github.event.* into its script', () => {
    const synthetic = parse(
      [
        'runs:',
        '  using: composite',
        '  steps:',
        '    - id: bad-input',
        '      shell: bash',
        '      run: curl "${{ inputs.base-url }}"',
        '    - id: bad-event',
        '      shell: bash',
        '      run: |',
        '        echo "checking"',
        '        echo ${{ github.event.pull_request.title }}',
        '    - id: good',
        '      shell: bash',
        '      env:',
        '        SJ_BASE_URL: ${{ inputs.base-url }}',
        '        SJ_TITLE: ${{ github.event.pull_request.title }}',
        '      run: curl "$SJ_BASE_URL" && echo "$SJ_TITLE" "${args[@]}"',
      ].join('\n'),
    ) as Action;
    expect(expressionsInRunScripts(synthetic.runs.steps)).toEqual([
      'bad-input: ${{ inputs.base-url }}',
      'bad-event: ${{ github.event.pull_request.title }}',
    ]);
  });
});
