import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { REVIEWERS, readScoring, refuseGit, type Reviewer, type Role, type Scoring, type Variant } from './config.ts';
import { figuresOf, nextLedger } from './figures.ts';
import { layOut, refuseStoredAnswers } from './layout.ts';
import { learn, loopOf } from './loop.ts';
import { printedLoop } from './loop-print.ts';
import { checkAll, readSitting, SEALS, sealPart, SHOWN_SEALS } from './material.ts';
import { fixed } from './numbers.ts';
import { printed } from './print.ts';
import { accept, brokenFreeze, crawlSite, freeze, isFrozen, loadRatios, packSite } from './run.ts';
import { sealFile } from './seal.ts';
import { isAskedAgain, show } from './shown.ts';
import { hasRefused, TAKE_OUT, tool } from './tool.ts';
import { layOutUnseen, printedUnseen, scoreUnseen } from './unseen.ts';

/** The one entry of the benchmark: `node bench/bench.ts <command> <folder>`. `README.md` gives the order. */

/** A mistake in how the command was called: exit code 2. */
class Usage extends Error {}

interface Command {
  args: string;
  help: string;
  run: (scoring: Scoring, args: string[]) => number | Promise<number>;
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function oneOf<T extends string>(value: string | undefined, accepted: readonly T[], what: string): T {
  if (!accepted.includes(value as T)) throw new Usage(`${what}: ${JSON.stringify(value ?? '')} is not known; accepted: ${accepted.join(', ')}`);
  return value as T;
}

const ROLES: readonly Role[] = ['before', 'after'];
/** What `briefs/site-agent.md` allows: nothing that opens a browser or accepts a proposal. */
const AGENT_COMMANDS: readonly string[] = ['review', 'analyze', 'plan', 'compare', 'history', 'report', 'runs'];
const VARIANTS: readonly Variant[] = ['before', 'after', 'before2', 'after2'];
/** Crawls of this many sites at once: more of them slow each other down, and then the load rule sets them aside. */
const SITES_AT_ONCE = 3;

/** The sites that were named, or all of them. */
function sitesOf(scoring: Scoring, named: readonly string[]): string[] {
  const all = scoring.sites.map((site) => site.id);
  return named.length === 0 ? all : named.map((site) => oneOf(site, all, 'site'));
}

async function eachSite(sites: readonly string[], work: (site: string) => Promise<string>): Promise<number> {
  const waiting = [...sites];
  let failed = 0;
  const worker = async (): Promise<void> => {
    for (let site = waiting.shift(); site !== undefined; site = waiting.shift()) {
      try {
        say(`${site}: ${await work(site)}`);
      } catch (e) {
        failed += 1;
        process.stderr.write(`${(e as Error).message}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: SITES_AT_ONCE }, worker));
  return failed === 0 ? 0 : 1;
}

/** The commands that run a build on the sites. They open browsers; the sites are only read. */
const RUNNING: Record<string, Command> = {
  crawl: {
    args: '<before|after> [site ...]',
    help: 'crawl each site twice, 60 s apart; a site that refuses gets no further request',
    run: (scoring, [build, ...named]) => {
      const role = oneOf(build, ROLES, 'build');
      return eachSite(sitesOf(scoring, named), async (site) => {
        const { refused, crawls } = await crawlSite(scoring, site, role);
        if (refused) throw new Error(`${site} REFUSED, stopped after ${crawls} finished crawls. ${TAKE_OUT}`);
        return `${crawls} finished crawls`;
      });
    },
  },
  load: {
    args: '[site ...]',
    help: 'the load rule: which crawls of the new build count',
    run: (scoring, named) => eachSite(sitesOf(scoring, named), async (site) => {
      if (hasRefused(scoring, site)) throw new Error(`${site} refused. ${TAKE_OUT}`);
      const crawls = loadRatios(scoring, site);
      for (const crawl of crawls) say(`${site} ${crawl.run} ${fixed(crawl.ratio, 2)} ${crawl.counts ? 'counts' : 'TOO SLOW: set both crawls of the site aside unread and crawl again'}`);
      if (crawls.some((crawl) => !crawl.counts)) throw new Error(`${site}: a crawl is too slow`);
      return 'both crawls count';
    }),
  },
  pack: {
    args: '<before|after> [site ...]',
    help: 'make the spec pack of each site, and the copies of the repeat sites',
    run: (scoring, [build, ...named]) => {
      const role = oneOf(build, ROLES, 'build');
      return eachSite(sitesOf(scoring, named), async (site) => {
        await packSite(scoring, site, role);
        return 'pack made';
      });
    },
  },
  tool: {
    args: '<site> <build> <command ...>',
    help: 'run one command of a build in the folder of a site; what the site agent uses',
    run: async (scoring, [named, build, ...command]) => {
      const site = oneOf(named, sitesOf(scoring, []), 'site');
      const variant = oneOf(build, VARIANTS, 'build');
      if (command.length === 0) throw new Usage('tool needs a command of smokejumper');
      const forbidden = command.find((arg) => /^--(?:cwd|config|pack)(?:=|$)/.test(arg)) ?? (AGENT_COMMANDS.includes(command[0]!) && (command[0] !== 'plan' || command.includes('--ingest')) ? undefined : command[0]);
      if (command[0] === 'report' && (!command.includes('--print') || command.length !== 2)) throw new Usage('report is not for a site agent; accepted: report --print, which opens nothing');
      if (forbidden !== undefined) throw new Usage(`${forbidden} is not for a site agent; accepted: ${AGENT_COMMANDS.join(', ')} (plan with --ingest only)`);
      const code = await tool(scoring, site, variant, command);
      say(`exit ${code}: read last-${command[0]}.out and last-${command[0]}.err`);
      return code;
    },
  },
  accept: {
    args: '<site> <build>',
    help: 'accept the drafts as written and run them once; after the last message of stage 1',
    run: async (scoring, [named, build]) => {
      const left = await accept(scoring, oneOf(named, sitesOf(scoring, []), 'site'), oneOf(build, VARIANTS, 'build'));
      if (left.length > 0) say(`not accepted: ${left.join(', ')}`);
      say('the journeys have run');
      return 0;
    },
  },
  freeze: {
    args: '<before|after>',
    help: 'write the hashes of the runs and answers of one build once; called again, check them',
    run: (scoring, [build]) => {
      const role = oneOf(build, ROLES, 'build');
      if (!isFrozen(scoring, role)) refuseStoredAnswers(scoring, role);
      if (!isFrozen(scoring, role)) say(`${role}: ${freeze(scoring, role)} files frozen`);
      if (role === 'before' && scoring.builds.before?.frozen === undefined) say('builds.before.frozen is not set, so nothing says that these runs are still those of the earlier scoring');
      const broken = brokenFreeze(scoring, role);
      say(broken.length === 0 ? `${role}: nothing changed` : broken.join('\n'));
      return broken.length === 0 ? 0 : 1;
    },
  },
};

const JUDGING: Record<string, Command> = {
  layout: {
    args: '',
    help: 'lay out review/ for the two reviewers and lead/ for the lead, once',
    run: (scoring) => {
      const { sites, notes, listed } = layOut(scoring);
      for (const { site, ai, anomalies, rows } of sites) say(`${site}: ${ai} AI findings, ${anomalies} anomalies, ${rows} rows of the code checks`);
      say(`${notes} setup notes, ${listed.A} and ${listed.B} listed problems`);
      if (isAskedAgain(scoring)) say('a build writes a summary: it is taken out of review/, and `show` lays it out after the labels are sealed');
      return 0;
    },
  },
  check: {
    args: '<A|B>',
    help: 'say what is missing or wrong in the files of one reviewer',
    run: (scoring, [who]) => {
      const reviewer: Reviewer = oneOf(who, REVIEWERS, 'reviewer');
      const problems = checkAll(scoring, reviewer);
      say(problems.length === 0 ? `${reviewer}: complete` : problems.join('\n'));
      return problems.length === 0 ? 0 : 1;
    },
  },
  seal: {
    args: `<${[...SEALS, ...SHOWN_SEALS].join('|')}>`,
    help: 'write the hashes of one part, once; labels only when they are complete',
    run: (scoring, [what]) => {
      const part = oneOf(what, [...SEALS, ...SHOWN_SEALS], 'part');
      say(`${part}: ${sealPart(scoring, part)} files sealed`);
      return 0;
    },
  },
  show: {
    args: '',
    help: 'lay out the reports with their summary for the second answers of part 4, once',
    run: (scoring) => {
      say(`${show(scoring)} files in shown/; the reviewers read BRIEF-shown.md`);
      return 0;
    },
  },
  score: {
    args: '',
    help: 'check every seal, then print the score and write lead/figures.json',
    run: (scoring) => {
      const data = readSitting(scoring);
      const figures = figuresOf(data);
      writeFileSync(join(scoring.folder, 'lead', 'figures.json'), `${JSON.stringify(figures, null, 1)}\n`);
      say(printed(figures, data.gone.length, scoring.smallCheck));
      const missing = ROLES.filter((role) => (figures.steps?.[role].missing.length ?? 0) > 0);
      for (const role of missing) process.stderr.write(`rubric 2 has no figure for the build ${role}: commands.log holds no command for ${figures.steps![role].missing.join(', ')}\n`);
      return missing.length === 0 ? 0 : 1;
    },
  },
};

const LATER: Record<string, Command> = {
  ledger: {
    args: '<new file>',
    help: 'write the labels that the next scoring starts from',
    run: (scoring, [file]) => {
      if (file === undefined) throw new Usage('ledger needs the file to write');
      if (scoring.smallCheck) throw new Error('a small check hands no label on: its labels never enter the ledger (D554)');
      const target = refuseGit(resolve(file));
      writeFileSync(target, `${JSON.stringify(nextLedger(readSitting(scoring)), null, 1)}\n`, { flag: 'wx' });
      sealFile(target);
      say(`written: ${target}, and its seal`);
      return 0;
    },
  },
  'unseen-layout': {
    args: '',
    help: 'lay out the unseen sites, judged for truth only',
    run: (scoring) => {
      for (const [site, kinds] of Object.entries(layOutUnseen(scoring))) say(`${site}: ${Object.keys(kinds).length} rows`);
      return 0;
    },
  },
  'unseen-score': {
    args: '',
    help: 'check every seal, then print what the reviewers said of the unseen sites',
    run: (scoring) => {
      const figures = scoreUnseen(scoring);
      writeFileSync(join(scoring.folder, 'lead', 'figures.json'), `${JSON.stringify(figures, null, 1)}\n`);
      say(printedUnseen(figures, scoring.sites.filter((site) => site.crawlOnly).map((site) => site.id)));
      return 0;
    },
  },
};

const LOOP: Record<string, Command> = {
  loop: {
    args: '',
    help: 'between releases: parts 1 to 5 of a new build from the labels of the last scoring, and where each point goes',
    run: (scoring) => {
      const figures = loopOf(scoring, { write: true });
      writeFileSync(join(scoring.folder, 'loop.json'), `${JSON.stringify({ ...figures, asked: figures.asked.map(({ site, key, variant }) => ({ site, key, variant })) }, null, 1)}\n`);
      say(printedLoop(figures));
      return figures.asked.length === 0 ? 0 : 1;
    },
  },
  learn: {
    args: '<site>',
    help: 'take in what a reader said of the findings in ask/<site>/, from answers/<site>.json',
    run: (scoring, [named]) => {
      const site = oneOf(named, sitesOf(scoring, []), 'site');
      const { taken, controls } = learn(scoring, site);
      say(`${site}: ${taken} labels taken in`);
      for (const who of REVIEWERS) say(`with reviewer ${who} the reader agrees on ${controls[who].same} of ${controls[who].of} old findings, and calls ${Math.abs(controls[who].lean)} ${controls[who].lean < 0 ? 'fewer' : 'more'} of them real`);
      return 0;
    },
  },
};

const COMMANDS: Record<string, Command> = { ...RUNNING, ...JUDGING, ...LATER, ...LOOP };
const MOST_ARGS: Record<string, number> = { check: 1, seal: 1, show: 0, score: 0, layout: 0, ledger: 1, 'unseen-layout': 0, 'unseen-score': 0, accept: 2, freeze: 1, loop: 0, learn: 1 };

const usage = (): string =>
  ['usage: node bench/bench.ts <command> <folder> [arguments]', 'The folder is the private folder of one scoring; it holds scoring.json. The steps are in bench/README.md.', '', ...Object.entries(COMMANDS).map(([name, c]) => `  ${`${name} <folder> ${c.args}`.trimEnd().padEnd(46)} ${c.help}`)].join('\n');

async function main([name, folder, ...args]: string[]): Promise<number> {
  if (name === undefined || name === '--help' || name === 'help') throw new Usage(usage());
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) throw new Usage(`unknown command ${JSON.stringify(name)}\n${usage()}`);
  if (folder === undefined) throw new Usage(`${name} needs the private folder of the scoring`);
  const extra = args[MOST_ARGS[name] ?? Infinity];
  if (extra !== undefined) throw new Usage(`${name} takes no ${JSON.stringify(extra)}`);
  return command.run(readScoring(folder), args);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exitCode = e instanceof Usage ? 2 : 1;
}
