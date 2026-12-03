import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { defaultChecks } from '@smokejumper/checks';
import {
  buildReport,
  createAuthStates,
  createRunDir,
  executeRun,
  InfraError,
  readBaseline,
  writeBaseline,
  silentLogger,
  type Logger,
  type Report,
  type SpecTarget,
} from '@smokejumper/core';
import { renderHtml, renderJson } from '@smokejumper/report';
import { ConfigError, SpecError, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import pkg from '../../package.json' with { type: 'json' };
import type { Io } from '../io';

export interface GlobalOptions {
  config?: string;
  cwd?: string;
  quiet?: boolean;
  verbose?: boolean;
}

export async function checkReachable(url: string): Promise<void> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
  } catch (e) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    throw new InfraError(`cannot reach ${url}: ${cause?.code ?? cause?.message ?? (e as Error).message}`);
  }
}

async function launchBrowser(io: Io): Promise<Browser> {
  const ws = io.env.SMOKEJUMPER_BROWSER_WS;
  try {
    return ws ? await chromium.connect(ws) : await chromium.launch({ headless: true });
  } catch (e) {
    throw new InfraError(
      `could not start the browser: ${(e as Error).message.split('\n')[0]}. Install it with: npx playwright install chromium`,
    );
  }
}

function logger(io: Io, opts: GlobalOptions): Logger {
  return {
    debug: (m) => opts.verbose && io.err(`debug: ${m}\n`),
    info: (m) => !opts.quiet && io.err(`${m}\n`),
    warn: (m) => io.err(`warning: ${m}\n`),
    error: (m) => io.err(`error: ${m}\n`),
  };
}

export interface ExecuteArgs {
  io: Io;
  opts: GlobalOptions & { json?: boolean; devServer?: boolean };
  config: ResolvedConfig;
  mode: 'crawl' | 'run';
  baseURL: string;
  reachableURL: string;
  specs: Spec[];
  targets: SpecTarget[];
  crawl?: { startURL: string; maxPages: number; excludes: string[]; viewports: number[] };
}

function summary(report: Report, reportPath: string, opts: GlobalOptions): string {
  const s = report.summary;
  const verdict = s.exitCode === 0 ? 'PASS' : s.exitCode === 1 ? 'FAIL' : 'INCOMPLETE';
  const lines = [
    `smokejumper ${verdict} (exit ${s.exitCode}): ${s.pages} pages, ${s.findings} findings (${s.gating} gating, ${s.suppressed} suppressed, ${s.baseline} baseline)`,
  ];
  if (!opts.quiet) {
    const gating = report.findings.filter((f) => f.gating);
    for (const f of gating.slice(0, 10)) {
      lines.push(`  [${f.severity}] ${f.source} ${f.route}@${f.viewports.join(',')}: ${f.message}`);
    }
    if (gating.length > 10) lines.push(`  ... and ${gating.length - 10} more gating findings`);
    if (report.warnings.length > 0) {
      lines.push(`  ${report.warnings.length} warning(s)${opts.verbose ? ':' : ' (see the report, or use --verbose)'}`);
      if (opts.verbose) for (const w of report.warnings) lines.push(`    ${w}`);
    }
  }
  lines.push(`report: ${reportPath}`);
  return lines.join('\n') + '\n';
}

export async function buildRunReport(
  args: ExecuteArgs,
  opts: { useBaseline: boolean },
): Promise<{ report: Report; runDir: string }> {
  const { io, opts: cli, config } = args;
  const log = cli.quiet ? silentLogger : logger(io, cli);
  for (const w of config.warnings) io.err(`warning: ${w}\n`);
  await checkReachable(args.reachableURL);

  const { runId, runDir } = await createRunDir(resolve(config.root, config.runsDir));
  const browser = await launchBrowser(io);
  let outcome;
  try {
    outcome = await executeRun(
      {
        mode: args.mode,
        baseURL: args.baseURL,
        targets: args.targets,
        ...(args.crawl ? { crawl: args.crawl } : {}),
        specs: args.specs,
        excludes: config.crawl.exclude,
        concurrency: config.concurrency,
        devServer: cli.devServer === true,
        runDir,
        deadline: Date.now() + config.budget.maxMinutes * 60_000,
      },
      { checks: defaultChecks, browser, auth: createAuthStates(config, { browser, baseURL: args.baseURL }), log },
    );
  } finally {
    await browser.close();
  }

  const baseline = opts.useBaseline ? await readBaseline(resolve(config.root, config.baseline.file)) : null;
  const report = buildReport(
    outcome,
    {
      toolVersion: pkg.version,
      runId,
      mode: args.mode,
      baseURL: args.baseURL,
      devServer: cli.devServer === true,
      judge: 'off',
      modelCalls: 0,
      costUsd: 0,
    },
    { baseline, specs: args.specs },
  );
  const json = renderJson(report);
  await writeFile(join(runDir, 'report.json'), json);
  await writeFile(join(runDir, 'report.html'), renderHtml(report));
  return { report, runDir };
}

export async function executeAndReport(args: ExecuteArgs): Promise<number> {
  const { report, runDir } = await buildRunReport(args, { useBaseline: true });
  args.io.err(summary(report, join(runDir, 'report.html'), args.opts));
  if (args.opts.json) args.io.out(renderJson(report));
  return report.summary.exitCode;
}

export async function recordBaseline(args: ExecuteArgs): Promise<number> {
  const { report } = await buildRunReport(args, { useBaseline: false });
  const file = resolve(args.config.root, args.config.baseline.file);
  const baseline = await writeBaseline(file, report.findings.filter((f) => f.status !== 'suppressed'));
  const n = baseline.entries.length;
  args.io.err(`baseline: wrote ${n} finding${n === 1 ? '' : 's'} to ${file}\n`);
  return 0;
}

export async function guarded(io: Io, opts: GlobalOptions, fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof InfraError || e instanceof ConfigError) {
      io.err(`error: ${e.message}\n`);
    } else if (e instanceof SpecError) {
      io.err(`error: ${e.message}\n`);
    } else {
      io.err(`error: unexpected failure: ${(e as Error).message}\n`);
      if (opts.verbose) io.err(`${(e as Error).stack ?? ''}\n`);
    }
    return 2;
  }
}
