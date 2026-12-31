// What the person typed for consent, cost or scope is not silently dropped by a hint (D396; review H18). For every result the tests know,
// each option of the command is typed alone, the hints are made, and every hint that has a command and no placeholder must (a) parse
// with the real program and (b) keep that option, unless the hinted command only reads a finished result, or the pair is in LOSSES with
// the reason. A new option of any command fails the guard until it is classified.
import { describe, expect, it } from 'vitest';
import type { Outcome } from '../src/outcome';
import { firedRules } from '../src/next-steps';
import { NARROWS_THE_RUN } from '../src/next-steps/scope';
import { ALL_VARIANTS, ctxOf, OPTIONS } from './next-steps-scenarios';
import { parseHint } from './next-steps-parse';
import { shellSplit } from './next-steps-shell';

type Kind = 'consent' | 'cost' | 'scope' | 'other';

/**
 * What each option of the program is, by name (the same name means the same kind on every command that has it): `consent` is what
 * the person agreed to (a model call, a project's files for another address, a replace), `cost` what a run spends, `scope` which
 * address, specs, pages or diff a command looks at, and `other` how a result is printed, which file it names or what it is called.
 */
const KIND: Readonly<Record<string, Kind>> = {
  // consent
  '--no-model': 'consent',
  '--project': 'consent',
  '--with-traces': 'consent',
  '--force': 'consent',
  '--dry-run': 'consent',
  '--check': 'consent',
  '--ai': 'consent',
  '--prune': 'consent',
  '--global': 'consent',
  '--no-spec-refresh': 'consent',
  '--no-judge': 'consent',
  '--undo': 'consent',
  // cost
  '--lighthouse': 'cost',
  '--max-pages': 'cost',
  '--variants': 'cost',
  '--judge-only': 'cost',
  '--no-visual': 'cost',
  '--fresh': 'cost',
  '--level': 'cost',
  '--max-pictures': 'cost',
  '--skip-unchanged': 'cost',
  '--model': 'cost',
  // scope
  '--base-url': 'scope',
  '--spec': 'scope',
  '--exclude': 'scope',
  '--ignore-robots': 'scope',
  '--tag': 'scope',
  '--changed': 'scope',
  '--base': 'scope',
  '--head': 'scope',
  '--allow-empty': 'scope',
  '--no-working-tree': 'scope',
  '--auth': 'scope',
  '--viewports': 'scope',
  '--dev-server': 'scope',
  '--crawl': 'scope',
  '--origin': 'scope',
  '--route': 'scope',
  '--routes-file': 'scope',
  '--everywhere': 'scope',
  '--run': 'scope',
  '--all': 'scope',
  '--framework': 'scope',
  '--run-id': 'scope',
  '--refresh': 'scope',
  '--pack': 'scope',
  '--proposal': 'scope',
  '--pr': 'scope',
  '--repo': 'scope',
  '--report': 'scope',
  '--with': 'scope',
  '--not-run': 'scope',
  '--agent': 'scope',
  '--endpoint': 'scope',
  '--default-port': 'scope',
  '--ingest': 'scope',
  '--ci': 'scope',
  '--scope': 'scope',
  '--checks': 'scope',
  '--test': 'scope',
  '--start': 'scope',
  '--serve': 'scope',
  '--wait': 'other',
  '--gate': 'other',
  // other: how a result is printed or named; --cwd and --config are program options that a hint repeats from the context and not from this table (next-steps-carry.test.ts, H3)
  '--json': 'other',
  '--quiet': 'other',
  '--verbose': 'other',
  '--version': 'other',
  '--print': 'other',
  '--zip': 'other',
  '--live': 'other',
  '--print-config': 'other',
  '--on': 'other',
  '--missing': 'other',
  '--format': 'other',
  '--limit': 'other',
  '--sort': 'other',
  '--slowest': 'other',
  '--widths': 'other',
  '--compare': 'other',
  '--no-compare': 'other',
  '--cwd': 'other',
  '--config': 'other',
  '--reason': 'other',
  '--list': 'other',
};

/** The commands that only read or write a finished result and look at no address, spec or page: they lose nothing when a run's option is not repeated. */
const READS_A_RESULT = new Set(['report', 'runs', 'compare', 'history', 'analyze', 'review', 'spec proposals', 'spec accept', 'comment', 'logs list', 'logs show', 'skills install', 'skills status']);

/** `<option> <command it is lost on>`: the reason, for each pair that is lost on purpose. A pair that never happens fails the test, so the list does not rot. */
const OWN_MODE = 'it picks the mode of the command just run (what it reads or writes), and the hinted command has its own mode';
const NO_FILTER = 'plan drafts routes that have no spec, so a spec filter or a diff does not apply to it; its reason says that plan --all drafts every route without a spec';
const NO_CHECKS = 'plan runs no checks and no audit, and this option only changes which checks a run applies';
const OWN_GROUP = 'it files the one run it was typed on under a group name; the hinted command makes another run, which the person did not name';
const OWN_ADDRESS = 'the hinted command names its own address in its words, and the address of this option was the one of the command just run';
const NOT_THE_OWN_ADDRESS = '--project changes nothing for the address of the config, and a hint for another address is not offered (H11), so nothing is dropped';
const SETS_UP_THE_SAVE = 'it says where to read the sign-in from or which origins to keep, which only the save used; run reads the saved file';

const NO_CI = 'it only says how run picks its specs, checks and model for a pull request; plan drafts specs and has none of the three';
const ROBOTS_ONLY_FEWER ='without it the hinted command reads robots.txt as usual, so it loads fewer pages and never more';
const LOSSES: Readonly<Record<string, string>> = {
  '--ignore-robots baseline': ROBOTS_ONLY_FEWER,
  '--ignore-robots plan': ROBOTS_ONLY_FEWER,
  '--ai baseline': 'baseline turns the model off itself (recordBaseline), so the hinted command calls none either',
  '--ai plan': 'only `--ai off` limits a model, and then the hint has no command (lacksNoModel); `on` is consent that plan needs no flag for',
  '--checks plan': NO_CHECKS,
  '--ci crawl': 'on init it asks for the workflow file too, which is an act of that command; the hinted crawl has no such mode',
  '--ci plan': NO_CI,
  '--scope plan': NO_FILTER,
  '--no-judge baseline': 'baseline turns the model off before it runs, so there is no judge for the hinted command to turn off',
  '--no-judge plan': 'plan has no advisory judge: only a run judges its pages, and plan drafts the specs',
  '--no-model baseline': 'baseline turns the model off itself (recordBaseline), so the hinted command calls none either',
  '--project baseline': NOT_THE_OWN_ADDRESS,
  '--project crawl': NOT_THE_OWN_ADDRESS,
  '--project plan': NOT_THE_OWN_ADDRESS,
  '--project run': NOT_THE_OWN_ADDRESS,
  '--prune crawl': 'it drops old entries from the baseline that the command just wrote: an act of that command, not a setting of a run',
  '--prune run': 'it drops old entries from the baseline that the command just wrote: an act of that command, not a setting of a run',
  '--lighthouse baseline': 'baseline has no Lighthouse: a Lighthouse finding never fails a run, so it is never in a baseline',
  '--lighthouse plan': NO_CHECKS,
  '--all run': OWN_MODE,
  '--allow-empty plan': NO_FILTER,
  '--base plan': NO_FILTER,
  '--base-url crawl': OWN_ADDRESS,
  '--changed plan': NO_FILTER,
  '--head plan': NO_FILTER,
  '--no-working-tree plan': NO_FILTER,
  '--spec crawl': 'a crawl visits pages found from links and has no spec filter, and the hinted crawl is of the whole address the baseline crawled',
  '--spec plan': NO_FILTER,
  '--tag plan': NO_FILTER,
  '--tag run': 'plan --tag only picks the specs to refresh and a refresh writes a pack, after which no run is offered; it is not a filter of the hinted run',
  '--crawl crawl': OWN_MODE,
  '--crawl plan': OWN_MODE,
  '--crawl run': OWN_MODE,
  '--default-port run': SETS_UP_THE_SAVE,
  '--endpoint run': SETS_UP_THE_SAVE,
  '--origin run': SETS_UP_THE_SAVE,
  '--dev-server plan': NO_CHECKS,
  '--viewports plan': NO_CHECKS,
  '--framework crawl': 'it only picks the config that init writes; the hinted command reads that config',
  '--framework ci': 'it only picks the config that init writes; the hinted command reads that config',
  '--ci ci': 'init --ci writes the ci block and the workflow; the hinted command is what they run',
  '--ingest run': OWN_MODE,
  '--pack run': OWN_MODE,
  '--proposal run': OWN_MODE,
  '--refresh run': OWN_MODE,
  '--routes-file run': OWN_MODE,
  '--run-id baseline': OWN_GROUP,
  '--run-id crawl': OWN_GROUP,
  '--run-id plan': OWN_GROUP,
  '--run-id run': OWN_GROUP,
};

const pathOf = (outcome: Outcome): string => ('sub' in outcome && ['auth', 'skills', 'spec', 'logs'].includes(outcome.command) ? `${outcome.command} ${outcome.sub}` : outcome.command);

describe('every option of the program is classified (H18)', () => {
  it('has each option name in the list of kinds, and none that no command has', () => {
    const names = [...new Set([...OPTIONS.values()].flatMap((options) => [...options.keys()]))].sort();

    expect(Object.keys(KIND).sort()).toEqual(names);
  });
});

describe('a hint keeps what the person typed for consent, cost or scope, or says why not (H18)', () => {
  const seen = new Set<string>();
  const problems: string[] = [];

  it('parses every hint that has no placeholder, and loses no consent, cost or scope option without a reason', async () => {
    let checked = 0;
    for (const { name, outcome } of ALL_VARIANTS) {
      const source = pathOf(outcome);
      for (const [flag, info] of OPTIONS.get(source) ?? []) {
        const given = [{ flag, value: info.takesValue ? 'x' : (true as const) }];
        for (const { hint } of firedRules(outcome, ctxOf({ given }))) {
          if (hint.command === null || hint.command.includes('<')) continue;
          const parsed = await parseHint(hint.command);
          const where = `${name} with ${flag} -> ${hint.command}`;
          checked += 1;
          if (!parsed.ok) {
            problems.push(`does not parse (${parsed.error}): ${where}`);
            continue;
          }
          const target = parsed.path.join(' ');
          const kind = KIND[flag];
          if (kind === 'other' || kind === undefined) continue;
          if (flag in NARROWS_THE_RUN && target === 'baseline') problems.push(`baseline after a narrowed run: ${where}`);
          const kept = shellSplit(hint.command).includes(flag);
          if (kept || READS_A_RESULT.has(target)) continue;
          const pair = `${flag} ${target}`;
          seen.add(pair);
          if (!(pair in LOSSES)) problems.push(`${kind} option lost with no reason (${pair}): ${where}`);
        }
      }
    }

    expect([...new Set(problems.map((p) => p.replace(/\).*$/, ')')))].sort()).toEqual([]);
    expect(checked).toBeGreaterThan(100);
    expect(Object.keys(LOSSES).filter((pair) => !seen.has(pair))).toEqual([]);
    expect(Object.values(LOSSES).filter((reason) => reason.length < 20)).toEqual([]);
  });
});
