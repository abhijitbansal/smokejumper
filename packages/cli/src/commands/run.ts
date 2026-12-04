import { resolve } from 'node:path';
import type { Command } from 'commander';
import { computeImpact } from '@smokejumper/impact';
import {
  loadConfig,
  loadSpecs,
  matchesPathGlobs,
  type ResolvedConfig,
} from '@smokejumper/spec';
import type { SpecTarget } from '@smokejumper/core';
import type { Io } from '../io';
import { executeAndReport, guarded, type ExecuteArgs, type GlobalOptions } from './shared';

export interface RunOptions extends GlobalOptions {
  spec?: string;
  baseUrl?: string;
  devServer?: boolean;
  json?: boolean;
  /** false with --no-model */
  model?: boolean;
  /** false with --no-judge */
  judge?: boolean;
  changed?: boolean;
  base?: string;
  head?: string;
}

/** Validates the flags, reads the config and specs, and returns what to execute, or an exit code. */
export async function prepareRun(options: RunOptions, io: Io): Promise<ExecuteArgs | number> {
  {
    const cwd = resolve(io.cwd, options.cwd ?? '.');
    const found = await loadConfig(cwd, options.config);
    if (!found) {
      io.err(`error: no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init\n`);
      return 2;
    }
    let baseURL = found.baseURL;
    if (options.baseUrl !== undefined) {
      try {
        const u = new URL(options.baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        baseURL = options.baseUrl.replace(/\/+$/, '');
      } catch {
        io.err(`error: --base-url "${options.baseUrl}" is not an http(s) URL\n`);
        return 2;
      }
    }
    const config: ResolvedConfig = { ...found, baseURL };

    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    if (loaded.errors.length > 0) {
      io.err(`error: ${loaded.errors.length} spec file(s) are invalid:\n`);
      for (const err of loaded.errors) io.err(`  ${err.message}\n`);
      return 2;
    }
    if (!options.quiet) for (const w of loaded.warnings) io.err(`warning: ${w.file}${w.line ? `:${w.line}` : ''}: ${w.message}\n`);

    let specs = loaded.specs;
    if (options.spec !== undefined) {
      const glob = options.spec;
      specs = specs.filter((s) => matchesPathGlobs([glob], s.id) || matchesPathGlobs([glob], s.relFile));
      if (specs.length === 0) {
        io.err(
          `error: --spec "${glob}" matches no spec. Spec ids: ${loaded.specs.map((s) => s.id).join(', ') || '(none found in ' + config.specsDir + ')'}\n`,
        );
        return 2;
      }
    }
    if (specs.length === 0) {
      io.err(`error: no specs found in ${config.specsDir}. Add spec files there (see the README).\n`);
      return 2;
    }
    const authNames = Object.keys(config.auth);
    for (const s of specs) {
      const auth = s.frontmatter.auth;
      if (auth !== undefined && !authNames.includes(auth)) {
        io.err(`error: ${s.relFile} uses auth "${auth}", which is not in config.auth. Accepted names: ${authNames.join(', ') || '(none configured)'}\n`);
        return 2;
      }
    }

    let changed: ExecuteArgs['changed'];
    if (options.changed) {
      if (!options.base) {
        io.err('error: --changed needs --base <ref> (the git ref the change is compared with, such as origin/main)\n');
        return 2;
      }
      const impact = await computeImpact({
        projectRoot: config.root,
        base: options.base,
        head: options.head,
        specs: loaded.specs,
        framework: config.framework,
        specsDir: config.specsDir,
        cacheDir: config.cache.dir,
        ignore: config.impact.ignore,
        global: config.impact.global,
      });
      const affected = new Set(impact.affected);
      specs = specs.filter((s) => affected.has(s.id));
      changed = { base: options.base, ...(options.head ? { head: options.head } : {}), impact };
    } else if (options.base !== undefined || options.head !== undefined) {
      io.err('error: --base and --head only apply together with --changed\n');
      return 2;
    }

    const targets: SpecTarget[] = specs.map((spec) => ({
      spec,
      url: spec.frontmatter.url ?? spec.frontmatter.route,
      viewports: spec.frontmatter.viewports ?? config.viewports,
      flowViewport: null,
    }));
    return {
      io,
      opts: options,
      config,
      mode: 'run',
      baseURL,
      reachableURL: baseURL,
      specs: loaded.specs,
      targets,
      ...(changed ? { changed } : {}),
    };
  }
}

export async function runRun(options: RunOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const prepared = await prepareRun(options, io);
    return typeof prepared === 'number' ? prepared : executeAndReport(prepared);
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('run')
    .description('run code checks, flows and the advisory judge for the specs in the config')
    .option('--spec <glob>', 'only specs whose id or file matches this glob')
    .option('--base-url <url>', 'override baseURL from the config')
    .option('--dev-server', 'the target is a dev server: duplicate requests do not gate')
    .option('--json', 'print report.json on stdout')
    .option('--no-model', 'never call the model: flows replay from the cache and rules only, and the judge is skipped')
    .option('--no-judge', 'skip the advisory judge')
    .option('--changed', 'run only the specs the git diff affects (needs --base)')
    .option('--base <ref>', 'with --changed: the git ref the change is compared with')
    .option('--head <ref>', 'with --changed: the git ref with the change (default: HEAD plus the working tree)')
    .action(async (_opts: RunOptions, cmd: Command) => {
      setCode(await runRun(cmd.optsWithGlobals<RunOptions>(), io));
    });
}
