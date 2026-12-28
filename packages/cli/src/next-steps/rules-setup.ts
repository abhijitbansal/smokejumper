import { gave, plural, words, type OutcomeOf, type Rule } from './rule';
import { ext, ph } from './words';

type Initialised = OutcomeOf<'init'>;

/** The config is in this folder, written now or already there: the next step is to try the app. */
const hasOwnConfig = (o: Initialised): boolean => o.configCreated || (o.configExisted && !o.configAbove);

export const INIT_RULES: readonly Rule<'init'>[] = [
  {
    id: 'init-crawl',
    when: (o) => hasOwnConfig(o) && o.startURL !== null,
    reason: () => 'start your app, then crawl it',
    command: (o) => words('crawl', ext(o.startURL ?? '', 'url')),
  },
  {
    id: 'init-plan',
    when: (o) => hasOwnConfig(o) && o.startURL !== null,
    reason: () => 'or draft a spec for a page',
    command: (o) => words('plan', ext(o.startURL ?? '', 'url')),
  },
  {
    id: 'init-skills',
    when: hasOwnConfig,
    reason: () => 'install the agent skills',
    command: () => words('skills', 'install'),
  },
  {
    id: 'init-own-config',
    when: (o) => o.configAbove,
    reason: () => 'to give this folder its own config',
    command: () => words('init', '--cwd', '.'),
  },
];

export const AUTH_RULES: readonly Rule<'auth'>[] = [
  {
    id: 'auth-run',
    when: (o) => o.saved && (o.specs ?? 0) > 0,
    // plain `run` runs every spec, so the reason says that and only counts the ones that use the sign-in (R17)
    reason: (o) => `the sign-in is saved; run your specs (${o.specs ?? 0} of them ${o.specs === 1 ? 'uses' : 'use'} it)`,
    command: () => words('run'),
  },
  {
    id: 'auth-crawl',
    when: (o) => o.saved && o.name !== null,
    reason: (o) => ((o.specs ?? 0) > 0 ? 'or crawl the app signed in with it' : 'the sign-in is saved; crawl the app signed in with it'),
    command: (o) => words('crawl', ph('url'), '--auth', ext(o.name ?? '', 'name')),
  },
];

export const SKILLS_RULES: readonly Rule<'skills'>[] = [
  {
    id: 'skills-restart',
    when: (o, c) => o.sub === 'install' && o.changed > 0 && !gave(c, '--dry-run'),
    reason: () => 'start your agent again so that it loads the skills',
  },
  {
    id: 'skills-make-config',
    // not after a stopped lookup: a config is there, and `init` would make a second one in this folder (R5)
    when: (o, c) => o.sub === 'install' && !c.hasConfig && c.configStopped !== true,
    reason: () => 'this folder has no smokejumper config yet',
    command: () => words('init'),
  },
  {
    id: 'skills-update',
    // not for a person who keeps the copies in the home folder only: the install would put all of them into the project (H13)
    when: (o) => o.sub === 'status' && (o.installed > 0 || o.installedHome === 0) && o.missing + o.outdated > 0,
    reason: (o) => installReason(o.missing, o.outdated),
    // for the one agent the project holds copies for, and for no other: the person left the other one out (R16)
    command: (o) => words('skills', 'install', ...(o.agentOnly === null ? [] : ['--agent', o.agentOnly])),
  },
  {
    // `skills install` leaves an edited copy as it is: only `--force` replaces it, so no command is offered (L3)
    id: 'skills-edited',
    when: (o) => o.sub === 'status' && o.edited > 0,
    reason: (o) => `${plural(o.edited, 'installed copy was', 'installed copies were')} edited; skills install leaves ${o.edited === 1 ? 'it' : 'them'}, and --force replaces your edits`,
  },
  {
    id: 'skills-update-home',
    when: (o) => o.sub === 'status' && o.outdatedHome > 0,
    reason: (o) => `${plural(o.outdatedHome, 'installed copy in your home folder is', 'installed copies in your home folder are')} older than this version`,
    command: () => words('skills', 'install', '--global'),
  },
];

/** What `skills install` can fix, in one sentence: the copies that are not there apart from the ones that are old (L2). */
function installReason(missing: number, outdated: number): string {
  const absent = `${plural(missing, 'copy is', 'copies are')} not installed here`;
  const old = `${plural(outdated, 'installed copy is', 'installed copies are')} older than this version`;
  if (outdated === 0) return absent;
  return missing === 0 ? old : `${absent}, and ${old}`;
}

const writesSpecs = (o: OutcomeOf<'plan'>): boolean => (o.mode === 'draft' || o.mode === 'ingest') && o.drafted > 0;

export const PLAN_RULES: readonly Rule<'plan'>[] = [
  {
    id: 'plan-review-drafts',
    when: writesSpecs,
    reason: (o) => {
      const written = `${plural(o.drafted, 'spec was', 'specs were')} written; check the text,`;
      return o.proposals > 0 ? `1. ${written} and accept the proposals you want` : `${written} then set status to approved`;
    },
  },
  {
    id: 'plan-run',
    when: writesSpecs,
    // a run before the proposals are accepted would check the pages without the flows that were just written
    reason: (o) => (o.proposals > 0 ? '2. check the specs against the app, then set status to approved' : 'check them against the app'),
    command: () => words('run'),
  },
  {
    id: 'plan-ai-pack',
    when: (o) => o.mode === 'pack' || o.mode === 'refresh',
    reason: () => 'the pack is for your agent to draft from; that sends pages to a model, so it is your call',
  },
];

export const SPEC_RULES: readonly Rule<'spec'>[] = [
  {
    id: 'spec-accept-line',
    when: (o) => o.sub === 'proposals' && (o.proposals ?? 0) > 0,
    reason: () => 'each proposal prints the command that accepts it; read it, then run that one',
  },
  {
    id: 'spec-run',
    when: (o) => o.sub === 'accept' && o.accepted,
    reason: () => 'check the updated spec',
    command: () => words('run'),
  },
];
