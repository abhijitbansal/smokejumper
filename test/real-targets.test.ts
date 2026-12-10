import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';
import { parseLabels, type UrlEval, type UrlFinding } from '../scripts/eval-url.ts';
import { renderRealTargetSummary } from '../scripts/real-targets-summary.ts';
import { makeTempDir } from './helpers/tmp.ts';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_FILE = join(root, '.github', 'workflows', 'real-targets.yml');
const LABELS_DIR = join(root, 'fixtures', 'real-targets');

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
  'continue-on-error'?: boolean;
}
interface Job {
  'runs-on': string;
  'timeout-minutes'?: number;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  name: string;
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
}

const workflow = parse(readFileSync(WORKFLOW_FILE, 'utf8')) as Workflow;
const SITES = [
  { job: 'foundry', site: 'foundry' },
  { job: 'books-toscrape', site: 'books-toscrape' },
];

function stepById(job: Job, id: string): Step {
  const found = job.steps.find((s) => s.id === id);
  if (!found) throw new Error(`no step with id "${id}"`);
  return found;
}

describe('real-targets workflow triggers', () => {
  it('runs on a weekly schedule and by hand', () => {
    const schedule = workflow.on.schedule as Array<{ cron: string }>;
    expect(schedule).toHaveLength(1);
    const [minute, hour, dayOfMonth, month, dayOfWeek] = (schedule[0] as { cron: string }).cron.split(' ');
    expect(minute).toMatch(/^\d+$/);
    expect(hour).toMatch(/^\d+$/);
    expect([dayOfMonth, month]).toEqual(['*', '*']);
    expect(dayOfWeek).toMatch(/^[0-6]$/);
    expect(Object.keys(workflow.on)).toContain('workflow_dispatch');
  });

  it('has no trigger other than the schedule and the manual one, so it never runs on a pull request or a push', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
  });

  it('only reads the repository, at the workflow level', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  it('has one job per target and nothing else', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual(['books-toscrape', 'foundry']);
  });
});

describe.each(SITES)('real-targets job $job', ({ job: jobName, site }) => {
  const job = workflow.jobs[jobName] as Job;
  const everyStep = job.steps;

  it('pins every action to a full commit id with the tag in a comment', () => {
    const text = readFileSync(WORKFLOW_FILE, 'utf8');
    const uses = everyStep.filter((s) => s.uses !== undefined).map((s) => s.uses as string);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
    for (const line of text.split('\n').filter((l) => /^\s*-?\s*uses:/.test(l))) expect(line).toMatch(/@[0-9a-f]{40} # v\d+/);
  });

  it('checks out every repository without leaving the token in its git config', () => {
    const checkouts = everyStep.filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const s of checkouts) expect(s.with?.['persist-credentials'], `step "${s.name}"`).toBe(false);
  });

  it('has a timeout so a hung crawl cannot hold the runner', () => {
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    expect(job['timeout-minutes']).toBeLessThanOrEqual(60);
  });

  it('never marks a step continue-on-error: the only failure it allows is decided in the eval step', () => {
    expect(everyStep.filter((s) => s['continue-on-error'] !== undefined)).toEqual([]);
  });

  it('runs eval --url against its own labels file, and that file exists and parses', async () => {
    const evalStep = stepById(job, 'eval');
    expect(evalStep.env?.SITE).toBe(site);
    const dir = await makeTempDir('sj-rt-');
    const argsFile = join(dir, 'args.txt');
    await stubbedEval(dir, evalStep, 0, argsFile);
    const args = readFileSync(argsFile, 'utf8').trim().split(' ');
    const labelsPath = args[args.indexOf('--labels') + 1] as string;
    expect(args.slice(0, 2)).toEqual(['eval', '--url']);
    expect(args[2]).toBe(evalStep.env?.TARGET_URL);
    expect(labelsPath).toBe(`fixtures/real-targets/${site}.labels.json`);
    const parsed = parseLabels(JSON.parse(readFileSync(join(root, labelsPath), 'utf8')));
    expect('labels' in parsed).toBe(true);
  });

  it('exits 2 when eval exits 2 and 0 for any other exit code', async () => {
    const evalStep = stepById(job, 'eval');
    const outcomes: Array<[number, number]> = [];
    for (const code of [0, 1, 2, 3, 130]) {
      const dir = await makeTempDir('sj-rt-');
      outcomes.push([code, await stubbedEval(dir, evalStep, code, join(dir, 'args.txt'))]);
    }
    expect(outcomes).toEqual([
      [0, 0],
      [1, 0],
      [2, 2],
      [3, 0],
      [130, 0],
    ]);
  });

  it('warns, without failing the job, when eval exits 3 because the crawl did not complete, and warns about no other code but its own', async () => {
    const evalStep = stepById(job, 'eval');
    const dir = await makeTempDir('sj-rt-');
    const incomplete = await stubbedEvalOutput(dir, evalStep, 3, join(dir, 'args.txt'));
    expect(incomplete.code).toBe(0);
    expect(incomplete.stdout).toMatch(/::warning::.*exited 3.*the crawl did not complete.*not a measurement/);
    const clean = await stubbedEvalOutput(await makeTempDir('sj-rt-'), evalStep, 0, join(dir, 'args2.txt'));
    expect(clean.stdout).not.toContain('::warning::');
  });

  it('uploads eval-url.json under a name of its own even when an earlier step failed', () => {
    const upload = everyStep.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with?.path).toBe('eval-url.json');
    expect(upload?.with?.name).toBe(`eval-url-${site}`);
    expect(upload?.if).toContain('always()');
  });

  it('writes the job summary even when the eval failed', () => {
    const summary = stepById(job, 'summary');
    expect(summary.if).toContain('always()');
    expect(summary.run).toContain(`real-targets-summary.ts "$SITE" eval-url.json "fixtures/real-targets/$SITE.labels.json" >> "$GITHUB_STEP_SUMMARY"`);
    expect(summary.env?.SITE).toBe(site);
  });
});

async function stubbedEval(dir: string, evalStep: Step, exitCode: number, argsFile: string): Promise<number> {
  return (await stubbedEvalOutput(dir, evalStep, exitCode, argsFile)).code;
}

async function stubbedEvalOutput(dir: string, evalStep: Step, exitCode: number, argsFile: string): Promise<{ code: number; stdout: string }> {
  const bin = join(dir, 'bin');
  const pnpm = join(bin, 'pnpm');
  const script = join(dir, 'step.sh');
  mkdirSync(bin, { recursive: true });
  writeFileSync(pnpm, '#!/bin/sh\necho "$@" > "$ARGS_FILE"\nexit "$STUB_EXIT"\n');
  chmodSync(pnpm, 0o755);
  writeFileSync(script, evalStep.run as string);
  try {
    const { stdout } = await run('bash', ['-e', '-o', 'pipefail', script], {
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH}`, ...evalStep.env, ARGS_FILE: argsFile, STUB_EXIT: String(exitCode) },
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: (e as { code: number }).code, stdout: (e as { stdout: string }).stdout };
  }
}

/** The shell line of a step that launches astro, as written in the workflow. */
function launchLine(script: string): string {
  const line = script.split('\n').find((l) => l.includes('node_modules/.bin/astro'));
  if (line === undefined) throw new Error('no line launches node_modules/.bin/astro');
  return line.trim();
}

/** Whitespace-separated arguments after the astro binary: what astro receives, token by token. */
function previewArgs(script: string): string[] {
  const tokens = launchLine(script).split(/\s+/);
  return tokens.slice(tokens.indexOf('node_modules/.bin/astro') + 1);
}

describe('real-targets foundry job without the token secret', () => {
  const job = workflow.jobs.foundry as Job;
  const gate = stepById(job, 'gate');

  async function runGate(token: string): Promise<{ output: string; summary: string; stdout: string }> {
    const dir = await makeTempDir('sj-gate-');
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const script = join(dir, 'gate.sh');
    writeFileSync(script, gate.run as string);
    const { stdout } = await run('bash', ['-e', '-o', 'pipefail', script], {
      env: { PATH: process.env.PATH, ...gate.env, FOUNDRY_REPO_TOKEN: token, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    });
    return { output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8'), stdout };
  }

  it('reads the token from the FOUNDRY_REPO_TOKEN secret', () => {
    expect(gate.env?.FOUNDRY_REPO_TOKEN).toBe('${{ secrets.FOUNDRY_REPO_TOKEN }}');
  });

  it('records present=false and says why in the job summary when the secret is empty', async () => {
    const { output, summary, stdout } = await runGate('');
    expect(output).toBe('present=false\n');
    expect(summary).toContain('FOUNDRY_REPO_TOKEN');
    expect(stdout).toContain('::notice::');
  });

  it('records present=true and prints no notice when the secret is set', async () => {
    const { output, summary, stdout } = await runGate('a-token');
    expect(output).toBe('present=true\n');
    expect(summary).toBe('');
    expect(stdout).not.toContain('a-token');
  });

  it('gates every later step on the gate output, and the secret reaches only the gate and the checkout of foundry', () => {
    const later = job.steps.filter((s) => s.id !== 'gate');
    expect(later.length).toBeGreaterThan(0);
    for (const s of later) expect(s.if, `step "${s.name}"`).toContain("steps.gate.outputs.present == 'true'");
    const withSecret = job.steps.filter((s) => JSON.stringify(s).includes('secrets.FOUNDRY_REPO_TOKEN')).map((s) => s.id ?? s.name);
    expect(withSecret).toEqual(['gate', 'checkout-foundry']);
  });

  it('checks out the private foundry repo without leaving the token in its git config', () => {
    const checkout = stepById(job, 'checkout-foundry');
    expect(checkout.with?.repository).toBe('abhijitbansal/foundry');
    expect(checkout.with?.['persist-credentials']).toBe(false);
  });

  it('builds foundry with astro build and serves it with astro preview on the address the eval crawls', () => {
    const build = stepById(job, 'build-foundry');
    const preview = stepById(job, 'preview-foundry');
    const evalStep = stepById(job, 'eval');
    expect(build.run).toContain('astro build');
    const args = previewArgs(preview.run as string);
    expect(args.slice(0, 1)).toEqual(['preview']);
    const host = args[args.indexOf('--host') + 1];
    const port = args[args.indexOf('--port') + 1];
    expect(args.indexOf('--host')).toBeGreaterThan(0);
    expect(args.indexOf('--port')).toBeGreaterThan(0);
    expect(evalStep.env?.TARGET_URL).toBe(`http://${host}:${port}/`);
  });

  it('turns off Astro telemetry, the framework foundry builds with, and not the Next.js one', () => {
    expect(job.env?.ASTRO_TELEMETRY_DISABLED).toBe('1');
    expect(job.env).not.toHaveProperty('NEXT_TELEMETRY_DISABLED');
  });

  it('starts the preview server binary itself, so the recorded pid is the server and not an npx wrapper', () => {
    const run = stepById(job, 'preview-foundry').run as string;
    const tokens = launchLine(run).split(/\s+/);
    expect(tokens.slice(0, 3)).toEqual(['nohup', 'node_modules/.bin/astro', 'preview']);
    expect(run).not.toContain('npx');
  });
});

describe('real-targets books-toscrape job', () => {
  it('crawls the public practice site and needs no secret', () => {
    const job = workflow.jobs['books-toscrape'] as Job;
    expect(stepById(job, 'eval').env?.TARGET_URL).toBe('https://books.toscrape.com');
    expect(JSON.stringify(job)).not.toContain('secrets.');
  });

  it('sets no Next.js telemetry variable: eval --url builds nothing here', () => {
    const job = workflow.jobs['books-toscrape'] as Job;
    expect(job.env ?? {}).not.toHaveProperty('NEXT_TELEMETRY_DISABLED');
  });
});

describe('labels files', () => {
  it.each(SITES)('$site.labels.json exists and is a valid labels list', ({ site }) => {
    const file = join(LABELS_DIR, `${site}.labels.json`);
    expect(existsSync(file)).toBe(true);
    const parsed = parseLabels(JSON.parse(readFileSync(file, 'utf8')));
    expect('error' in parsed ? parsed.error : 'ok').toBe('ok');
  });

  it('has a README that says what a label is and how to add one', () => {
    const text = readFileSync(join(LABELS_DIR, 'README.md'), 'utf8');
    expect(text).toContain('false-positive');
    expect(text).toContain('"real"');
    expect(text).toContain('fingerprint');
    expect(text).toContain('<site>.labels.json');
  });

  it('has a README that says the schedule runs only from the default branch and that GitHub turns it off after 60 days', () => {
    const text = readFileSync(join(LABELS_DIR, 'README.md'), 'utf8');
    expect(text).toContain('only from the default branch');
    expect(text).toContain('60 days');
  });
});

const finding = (over: Partial<UrlFinding> = {}): UrlFinding => ({
  fingerprint: 'fp-1',
  source: 'overflow',
  severity: 'medium',
  status: 'new',
  gating: true,
  route: '/a',
  message: 'Text is clipped',
  ...over,
});
const evalOf = (findings: UrlFinding[], over: Partial<UrlEval> = {}): UrlEval => ({
  url: 'https://example.test/',
  pages: 4,
  skippedPages: 0,
  exitCode: 0,
  incompletePages: 0,
  budgetExhausted: false,
  wallMs: 120_000,
  pagesPerMinute: 2,
  templateGroups: findings.length,
  perPage: [],
  findings,
  ...over,
});

describe('renderRealTargetSummary', () => {
  it('lists a fingerprint with no label and leaves out labelled ones', () => {
    const md = renderRealTargetSummary(
      'foundry',
      evalOf([finding({ fingerprint: 'fp-known' }), finding({ fingerprint: 'fp-new', route: '/b', message: 'Heading skipped a level' })]),
      [{ fingerprint: 'fp-known', label: 'real' }],
    );
    expect(md).toContain('| `fp-new` | medium | overflow | `/b` | `Heading skipped a level` |');
    expect(md).not.toContain('fp-known');
    expect(md).toContain('fixtures/real-targets/foundry.labels.json');
  });

  it('says every finding is labelled when none is new, and lists no table', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-known' })]), [{ fingerprint: 'fp-known', label: 'false-positive' }]);
    expect(md).toContain('All findings are labelled.');
    expect(md).not.toContain('| fingerprint |');
    expect(md).toContain('1 false positive');
  });

  it('does not list a suppressed finding as one to label', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-quiet', status: 'suppressed' })]), []);
    expect(md).not.toContain('fp-quiet');
    expect(md).toContain('All findings are labelled.');
  });

  it('lists a fingerprint once when two findings share it, ordered by route then fingerprint', () => {
    const md = renderRealTargetSummary(
      'foundry',
      evalOf([
        finding({ fingerprint: 'fp-z', route: '/a' }),
        finding({ fingerprint: 'fp-b', route: '/b' }),
        finding({ fingerprint: 'fp-b', route: '/b' }),
        finding({ fingerprint: 'fp-a', route: '/a' }),
      ]),
      [],
    );
    const listed = [...md.matchAll(/^\| `(fp-[a-z])` \|/gm)].map((m) => m[1]);
    expect(listed).toEqual(['fp-a', 'fp-z', 'fp-b']);
  });

  it('keeps a message with a pipe, a newline or markup inside one table cell', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-x', message: 'a | b\nc <img src=x>' })]), []);
    const row = md.split('\n').find((l) => l.startsWith('| `fp-x`'));
    expect(row).toBe('| `fp-x` | medium | overflow | `/a` | `a \\| b c <img src=x>` |');
  });

  it('renders a message and a route a site controls as code spans, so no link or image goes live', () => {
    const message = '[verify](https://evil.example) ![x](https://tracker.example/p.png) `tick` a | b';
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-x', route: '/[a](https://evil.example)', message })]), []);
    const row = md.split('\n').find((l) => l.startsWith('| `fp-x`'));
    expect(row).toBe("| `fp-x` | medium | overflow | `/[a](https://evil.example)` | `[verify](https://evil.example) ![x](https://tracker.example/p.png) 'tick' a \\| b` |");
  });

  it('truncates a very long message', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-x', message: 'x'.repeat(500) })]), []);
    const row = md.split('\n').find((l) => l.startsWith('| `fp-x`')) as string;
    expect(row.length).toBeLessThan(300);
    expect(row).toContain('…');
  });

  it('names labels that match no finding in this run', () => {
    const md = renderRealTargetSummary('foundry', evalOf([]), [{ fingerprint: 'fp-gone', label: 'real' }]);
    expect(md).toContain('Labels matching no finding in this run');
    expect(md).toContain('`fp-gone`');
  });

  it('prints the false positives per 20 pages against the target', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-a' })]), [{ fingerprint: 'fp-a', label: 'false-positive' }]);
    expect(md).toContain('false positives per 20 pages: 5.00 (target: under 1); target NOT met');
    expect(md).not.toContain('lower bound');
  });

  it('counts live findings, their distinct fingerprints and the suppressed ones, as the label count does', () => {
    const md = renderRealTargetSummary(
      'foundry',
      evalOf([finding({ fingerprint: 'fp-a' }), finding({ fingerprint: 'fp-a' }), finding({ fingerprint: 'fp-b', status: 'suppressed' })], { templateGroups: 1 }),
      [],
    );
    expect(md).toContain('live findings 2 in 1 distinct fingerprint(s) (1 suppressed), template groups 1');
    expect(md).toContain('### 1 finding to label');
  });

  it('adds a lower-bound note to a target met verdict while a finding is unlabelled', () => {
    const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-a' })]), []);
    expect(md).toContain('false positives per 20 pages: 0.00 (target: under 1); target met (lower bound: 1 unlabelled)');
  });

  it('adds a lower-bound note to a target NOT met verdict while a finding is unlabelled', () => {
    const md = renderRealTargetSummary(
      'foundry',
      evalOf([finding({ fingerprint: 'fp-a' }), finding({ fingerprint: 'fp-b' }), finding({ fingerprint: 'fp-c' })]),
      [{ fingerprint: 'fp-a', label: 'false-positive' }],
    );
    expect(md).toContain('target NOT met (lower bound: 2 unlabelled)');
  });

  describe('a crawl that did not complete', () => {
    const labels = [{ fingerprint: 'fp-a', label: 'real' as const }];
    const clean = [finding({ fingerprint: 'fp-a' })];

    it('says not measured after exit 3, and prints no target verdict, though no false positive was labelled', () => {
      const md = renderRealTargetSummary('foundry', evalOf(clean, { exitCode: 3 }), labels);
      expect(md).toContain('not measured: the crawl did not complete (exit 3');
      expect(md).not.toMatch(/target met|target NOT met/);
      expect(md).not.toContain('0 false positives');
    });

    it('says not measured, and how many pages, when a check threw although findings made the exit code 1', () => {
      const md = renderRealTargetSummary('foundry', evalOf(clean, { exitCode: 1, incompletePages: 2 }), labels);
      expect(md).toContain('not measured: the crawl did not complete');
      expect(md).toContain('a check threw on 2 page(s)');
      expect(md).not.toMatch(/target met|target NOT met/);
    });

    it('says not measured, and that the time budget ran out, although a finding made the exit code 1', () => {
      const md = renderRealTargetSummary('foundry', evalOf(clean, { exitCode: 1, budgetExhausted: true }), labels);
      expect(md).toContain('not measured: the crawl did not complete');
      expect(md).toContain('the time budget ran out');
      expect(md).not.toMatch(/target met|target NOT met/);
    });

    it('still lists the findings to label, with no lower-bound note since there is no verdict', () => {
      const md = renderRealTargetSummary('foundry', evalOf([finding({ fingerprint: 'fp-new' })], { exitCode: 3 }), []);
      expect(md).toContain('| `fp-new` |');
      expect(md).not.toContain('lower bound');
    });

    it('prints the verdict for a crawl that completed', () => {
      const md = renderRealTargetSummary('foundry', evalOf(clean, { exitCode: 1 }), labels);
      expect(md).toContain('target met');
      expect(md).not.toContain('lower bound');
      expect(md).not.toContain('not measured');
    });
  });

  it('says no report was written when eval produced none', () => {
    const md = renderRealTargetSummary('foundry', null, []);
    expect(md).toContain('foundry');
    expect(md).toContain('no eval-url.json');
  });
});

describe('scripts/real-targets-summary.ts', () => {
  async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await run(process.execPath, [join(root, 'scripts', 'real-targets-summary.ts'), ...args]);
      return { code: 0, stdout, stderr };
    } catch (e) {
      const err = e as { code: number; stdout: string; stderr: string };
      return { code: err.code, stdout: err.stdout, stderr: err.stderr };
    }
  }

  it('prints the markdown for a report and a labels file', async () => {
    const dir = await makeTempDir('sj-sum-');
    const report = join(dir, 'eval-url.json');
    const labels = join(dir, 'labels.json');
    writeFileSync(report, JSON.stringify(evalOf([finding({ fingerprint: 'fp-new' })])));
    writeFileSync(labels, '[]');
    const r = await runCli(['foundry', report, labels]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('| `fp-new` | medium | overflow | `/a` | `Text is clipped` |');
  });

  it('prints a no-report note and exits 0 when the report file is missing', async () => {
    const dir = await makeTempDir('sj-sum-');
    const labels = join(dir, 'labels.json');
    writeFileSync(labels, '[]');
    const r = await runCli(['foundry', join(dir, 'absent.json'), labels]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('no eval-url.json');
  });

  it('exits 2 and names the missing field, with no stack trace, when the report lacks one', async () => {
    const dir = await makeTempDir('sj-sum-');
    const report = join(dir, 'eval-url.json');
    const labels = join(dir, 'labels.json');
    writeFileSync(report, '{}');
    writeFileSync(labels, '[]');
    const r = await runCli(['foundry', report, labels]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`real-targets-summary: cannot read the report: ${report}: `);
    expect(r.stderr).toContain('"url"');
    expect(r.stderr).not.toContain('    at ');
    expect(r.stdout).toBe('');
  });

  it('exits 2 and names the field when the report is from before the incompletePages field', async () => {
    const dir = await makeTempDir('sj-sum-');
    const report = join(dir, 'eval-url.json');
    const labels = join(dir, 'labels.json');
    const { incompletePages: _gone, ...older } = evalOf([finding()]);
    writeFileSync(report, JSON.stringify(older));
    writeFileSync(labels, '[]');
    const r = await runCli(['foundry', report, labels]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('"incompletePages"');
    expect(r.stdout).toBe('');
  });

  it('exits 2 and names the problem when the labels file is invalid', async () => {
    const dir = await makeTempDir('sj-sum-');
    const labels = join(dir, 'labels.json');
    writeFileSync(labels, '[{"fingerprint":"fp-1","label":"maybe"}]');
    const r = await runCli(['foundry', join(dir, 'absent.json'), labels]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('"label" must be "real" or "false-positive"');
  });

  it('exits 2 and lists the arguments when called with the wrong number', async () => {
    const r = await runCli(['foundry']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('usage: real-targets-summary.ts <site> <eval-url.json> <labels.json>');
  });
});
