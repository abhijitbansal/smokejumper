import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { folderOf, readJson, runsOf, type Role, type RunKind, type Scoring, type Variant } from './config.ts';
import type { Report } from './report.ts';

/**
 * Every command of a build goes through `tool`. It keeps two promises to the sites: one that refused is never asked again, and
 * no site is opened twice at the same time.
 */

const REFUSED_LINKS = 3;

/** A page or the start address answered 403 or 429, or three links or more answered 429. */
export function isRefused(errors: string, report: Pick<Report, 'pages' | 'findings'> | undefined): boolean {
  if (/status (403|429)/.test(errors)) return true;
  if (report === undefined) return false;
  const links = new Set(report.findings.map((finding) => finding.message).filter((message) => message.includes('returns 429')));
  return report.pages.some((page) => page.status === 403 || page.status === 429) || links.size >= REFUSED_LINKS;
}

const refusalFile = (scoring: Scoring, site: string): string => join(scoring.folder, 'refused', site);
export const hasRefused = (scoring: Scoring, site: string): boolean => existsSync(refusalFile(scoring, site));

export function refuseRefused(scoring: Scoring, site: string): void {
  if (hasRefused(scoring, site)) throw new Error(`${site} refused before: it gets no further request`);
}

const opensPages = (args: readonly string[]): boolean => !['review', 'analyze', 'compare', 'history', 'report', 'runs', 'spec'].includes(args[0]!) && !(args[0] === 'plan' && args.includes('--ingest'));

const KIND_OF: Readonly<Record<string, RunKind>> = { crawl: 'full', run: 'specrun' };
const lastReport = (scoring: Scoring, site: string, variant: Variant, command: string): string | undefined => {
  const kind = KIND_OF[command];
  return kind === undefined ? undefined : runsOf(scoring, site, variant, kind).at(-1);
};

const MOST_BROWSERS = 5;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Marks a site as open; the mark of a process that ended does not count. Gives back what takes the mark away. */
function occupy(scoring: Scoring, site: string): () => void {
  const folder = join(scoring.folder, 'busy');
  mkdirSync(folder, { recursive: true });
  const isBusy = (name: string): boolean => isAlive(Number(readFileSync(join(folder, name), 'utf8')) || 0);
  const busy = readdirSync(folder).filter(isBusy);
  if (busy.includes(site)) throw new Error(`${site} is busy: another command has it open`);
  if (busy.length >= MOST_BROWSERS) throw new Error(`five browsers are at work (${busy.join(', ')}): wait for one`);
  const mark = join(folder, site);
  rmSync(mark, { force: true });
  writeFileSync(mark, String(process.pid), { flag: 'wx' });
  return () => rmSync(mark, { force: true });
}

/** The same surroundings for every build: no setting of this computer reaches the tool. */
function environment(): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([name]) => !name.startsWith('SMOKEJUMPER_') && name !== 'CI');
  return { ...Object.fromEntries(kept), SMOKEJUMPER_PLAIN: '1', SMOKEJUMPER_RUN_ID_HOST: '0' };
}

function start(cli: string, cwd: string, args: readonly string[]): Promise<number> {
  const [out, err] = [openSync(join(cwd, `last-${args[0]}.out`), 'w'), openSync(join(cwd, `last-${args[0]}.err`), 'w')];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, '--cwd', cwd, ...args], { stdio: ['ignore', out, err], env: environment() });
    for (const file of [out, err]) closeSync(file);
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** Runs one command of a build in the folder of a site. Its output lies beside it, for the site agent to read. */
export async function tool(scoring: Scoring, site: string, variant: Variant, args: readonly string[]): Promise<number> {
  const role = variant.replace('2', '') as Role;
  const installed = scoring.builds[role]?.tool;
  if (installed === undefined) throw new Error(`scoring.json: builds.${role}.tool is needed to run the build`);
  if (!/^[a-z-]+$/.test(args[0] ?? '')) throw new Error(`${JSON.stringify(args[0])} is no command`);
  const visits = opensPages(args);
  if (visits) refuseRefused(scoring, site);
  const cwd = folderOf(scoring, site, variant);
  mkdirSync(cwd, { recursive: true });
  const free = visits ? occupy(scoring, site) : () => undefined;
  const [begun, before] = [Date.now(), lastReport(scoring, site, variant, args[0]!)];
  try {
    const code = await start(join(installed, 'node_modules', 'smokejumper', 'dist', 'cli.js'), cwd, args);
    const line = `${site} ${variant} exit=${code} secs=${Math.round((Date.now() - begun) / 1000)} at=${new Date().toISOString()} args=${args.join(' ')}`;
    appendFileSync(join(cwd, 'commands.log'), `${line.replace(/[\r\n]+/g, ' ')}\n`);
    if (visits) noteRefusal(scoring, site, variant, args[0]!, before);
    return code;
  } finally {
    free();
  }
}

function noteRefusal(scoring: Scoring, site: string, variant: Variant, command: string, before: string | undefined): void {
  const last = lastReport(scoring, site, variant, command);
  const errors = readFileSync(join(folderOf(scoring, site, variant), `last-${command}.err`), 'utf8');
  if (!isRefused(errors, last === undefined || last === before ? undefined : readJson<Report>(join(last, 'report.json')))) return;
  mkdirSync(dirname(refusalFile(scoring, site)), { recursive: true });
  writeFileSync(refusalFile(scoring, site), `${new Date().toISOString()} ${variant} ${command}\n`);
}
