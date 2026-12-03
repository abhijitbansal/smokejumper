import type { Command } from 'commander';
import type { Io } from '../io';
import { prepareCrawl } from './crawl';
import { prepareRun } from './run';
import { guarded, recordBaseline, type GlobalOptions } from './shared';

export interface BaselineOptions extends GlobalOptions {
  spec?: string;
  crawl?: string;
}

export async function runBaseline(options: BaselineOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const prepared = options.crawl !== undefined
      ? await prepareCrawl(options.crawl, options, io)
      : await prepareRun(options, io);
    return typeof prepared === 'number' ? prepared : recordBaseline(prepared);
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('baseline')
    .description('record the current findings so that later runs fail only on new ones')
    .option('--spec <glob>', 'only specs whose id or file matches this glob')
    .option('--crawl <url>', 'record what a crawl of this URL finds instead of running the specs')
    .action(async (_opts: BaselineOptions, cmd: Command) => {
      setCode(await runBaseline(cmd.optsWithGlobals<BaselineOptions>(), io));
    });
}
