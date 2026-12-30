import { REVIEWERS, type Role } from './config.ts';
import { PASS_P, releaseCondition, verdictOf, type BuildFigures, type Figures } from './figures.ts';
import { fixed } from './numbers.ts';
import { totalOf, type Share, type Tally } from './score.ts';
import { STEPS, type StepsScore } from './steps.ts';

/** The figures as Markdown, ready for `SETTLEMENT.md`. */

const PARTS = ['1 findings are true (30)', '2 real problems are found (20)', '3 AI review adds value (15)', '4 next fix is clear (15)', '5 runs finish and repeat (10)', '6 setup is easy (10)'];
const COLUMNS = REVIEWERS.flatMap((who) => (['before', 'after'] as const).map((role) => ({ who, role })));
const QUESTIONS = ['the verdict is clear in 10 seconds', 'the first item is the right first item', 'each card says what to do', 'the evidence is enough to act', 'the volume is manageable'];

const row = (name: string, cells: readonly string[]): string => `| ${name} | ${cells.join(' | ')} |`;
const share = ([hits, of]: Share): string => `${hits}/${of}`;
const tally = (t: Tally): string => `${t.real} real, ${t.trivial} trivial, ${t.false} false`;
const list = (values: readonly number[]): string => values.map((v) => fixed(v, 1)).join(', ');

const SMALL_CHECK = '**A small check, not a score: it proves no gain.** It may stop or narrow a change, and its labels never enter the ledger (D554).';

const PARTS_BY_THREE = PARTS.with(1, '2 real problems are found, by severity (20)').with(5, '6 setup is easy, per agent (10)');

/** Rubric 3 on top (D657), and the heading of the old total under it. Nothing for a sitting without its evidence. */
function rubricThree(figures: Figures, goneCount: number): string[] {
  const condition = releaseCondition(figures);
  if (condition === undefined) return [];
  const cells = (take: (rubric3: NonNullable<BuildFigures['rubric3']>) => string): string[] => COLUMNS.map(({ who, role }) => take(figures.reviewers[who][role].rubric3!));
  const bold = (values: string[]): string[] => values.map((value) => `**${value}**`);
  const joined = COLUMNS.some(({ who, role }) => figures.reviewers[who][role].rubric3!.apart !== undefined);
  return [
    '## Rubric 3, the headline',
    '',
    '| Part (points) | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    ...PARTS_BY_THREE.map((name, i) => row(name, cells((r) => fixed(r.every.parts[i]!, 1)))),
    row('**every row counts**', bold(cells((r) => r.every.total))),
    row('**a repeat counts as trivial**', bold(cells((r) => r.once.total))),
    ...(joined ? [row('every joined finding by itself (D650): total', cells((r) => r.apart ?? r.every.total))] : []),
    '',
    `With the ${goneCount} listed problems that their site has fixed, every row: ${cells((r) => r.withGone).join(', ')}.`,
    '',
    `Release condition (D657): ${condition.met ? 'met.' : `not met. ${condition.misses.join('; ')}.`}`,
    '',
    '## Rubric 1, the old total',
    '',
  ];
}

/** Part 6 of rubric 2 and its totals, then the ten steps: how many site agents did each without trouble. */
function rubricTwo(steps: Record<Role, StepsScore>, cells: (take: (build: BuildFigures) => string) => string[]): string[] {
  const figure = (take: (rubric2: NonNullable<BuildFigures['rubric2']>) => string): string[] => cells((b) => (b.rubric2 === undefined ? 'no figure' : take(b.rubric2)));
  const share = (role: Role, i: number): string => `${steps[role].steps[i]!.passed}/${steps[role].steps[i]!.of}`;
  return [
    '## Rubric 2, beside the score',
    '',
    'Rubric 2 has parts 1 to 5 of rubric 1 and another part 6: ten setup steps, one point each, times the share of the site agents that did the step without trouble.',
    '',
    '| | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    row('part 6 of rubric 2 (10)', figure((r) => fixed(r.points, 1))),
    row('total of rubric 2, every row counts', figure((r) => r.every)),
    row('total of rubric 2, a repeat counts as trivial', figure((r) => r.once)),
    '',
    '| Step, agents without trouble | before | after |',
    '|---|---|---|',
    ...STEPS.map(({ name }, i) => row(name, [share('before', i), share('after', i)])),
    '',
  ];
}

/** Setup by real difficulty (D638) beside the score. Nothing for labels that do not say who was blocked. */
function realDifficulty(figures: Figures): string[] {
  const of = COLUMNS.map(({ who, role }) => ({ who, role, setup: figures.reviewers[who].setup[role]?.blocking, parts: figures.reviewers[who][role] }));
  if (of.some(({ setup }) => setup === undefined)) return [];
  const totals = (way: 'every' | 'once'): string[] => of.map(({ setup, parts }) => totalOf(parts[way].parts.with(5, setup!.points)));
  return [
    '## Setup by real difficulty, beside the score',
    '',
    'Rubric 1 with another part 6: it counts only an obstacle that stopped an agent, cost it work or misled it, at the same weights.',
    '',
    '| | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    row('setup by real difficulty (10)', of.map(({ setup }) => fixed(setup!.points, 1))),
    row('total with it, every row counts', totals('every')),
    row('total with it, a repeat counts as trivial', totals('once')),
    '',
    ...of.map(({ who, role, setup }) => `- Blocked somebody, reviewer ${who}, build ${role}: ${setup!.names.join('; ') || 'none'}`),
    '',
  ];
}

/** A line for each build that gave usability ideas, and none for one that gave none. */
function ideaLines(figures: Figures): string[] {
  return (['before', 'after'] as const).flatMap((role) => {
    const shares = REVIEWERS.flatMap((who) => {
      const ideas = figures.reviewers[who][role].ideas;
      return ideas === undefined ? [] : [`${who} ${ideas[0]} of ${ideas[1]} (${fixed((100 * ideas[0]) / ideas[1], 0)} percent)`];
    });
    return shares.length === 0 ? [] : [`Usability ideas of the build ${role} that are real, beside the score: ${shares.join(', ')}.`, ''];
  });
}

export function printed(figures: Figures, goneCount: number, smallCheck = false): string {
  const cells = (take: (build: BuildFigures) => string): string[] => COLUMNS.map(({ who, role }) => take(figures.reviewers[who][role]));
  const setupCells = (take: (who: (typeof COLUMNS)[number]) => string): string[] => COLUMNS.map(take);
  const setupOf = (who: 'A' | 'B', role: Role) => figures.reviewers[who].setup[role]!;
  const bold = (values: string[]): string[] => values.map((value) => `**${value}**`);
  const shown = cells((b) => (b.shown === undefined ? 'none' : `${fixed(b.shown.partFour, 1)} (total ${b.shown.total})`));
  return [
    ...(smallCheck ? [SMALL_CHECK, ''] : []),
    ...rubricThree(figures, goneCount),
    '| Part (points) | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    ...PARTS.map((name, i) => row(name, cells((b) => fixed(b.every.parts[i]!, 1)))),
    row('**every row counts**', bold(cells((b) => b.every.total))),
    row('**a repeat counts as trivial**', bold(cells((b) => b.once.total))),
    ...(COLUMNS.some(({ who, role }) => figures.reviewers[who][role].apart !== undefined) ? [row('every joined finding by itself (D650): total', cells((b) => b.apart?.every ?? b.every.total)), row('part 3, every joined finding by itself', cells((b) => fixed(b.apart?.partThree ?? b.every.parts[2]!, 1)))] : []),
    row('part 1, a repeat counts as trivial', cells((b) => fixed(b.once.parts[0]!, 1))),
    row('part 3, a repeat counts as trivial', cells((b) => fixed(b.once.parts[2]!, 1))),
    '',
    `${goneCount} listed problems are fixed by their site and left out above. With them, every row: ${cells((b) => b.every.withGone.total).join(', ')}; a repeat as trivial: ${cells((b) => b.once.withGone.total).join(', ')}.`,
    '',
    ...ideaLines(figures),
    ...(figures.steps === undefined ? [] : rubricTwo(figures.steps, cells)),
    ...realDifficulty(figures),
    '## Better or not',
    '',
    ...(smallCheck ? ['A small check proves no gain: these lines decide nothing.', ''] : []),
    'Exact sign-flip test over the sites, mean of both reviewers, two-sided, limit 0.05. The first line decides, the others explain.',
    ...(releaseCondition(figures) === undefined ? [] : [`"Better" in these lines is not the release condition, which asks p below ${PASS_P} for rubric 3 (D657).`]),
    '',
    ...figures.gains.map((gain) => `- ${gain.name}: ${verdictOf(gain)}. Per site: ${list(gain.both.differences)}. A ${fixed(gain.A.mean, 2)} (p ${fixed(gain.A.p, 3)}), B ${fixed(gain.B.mean, 2)} (p ${fixed(gain.B.p, 3)}).`),
    '',
    '## Behind the parts',
    '',
    '| | before, A | after, A | before, B | after, B |',
    '|---|---|---|---|---|',
    row('must fix, crawl 1', cells((b) => tally(b.one.every.crawls[0]!.mustFix))),
    row('must fix, crawl 2', cells((b) => tally(b.one.every.crawls[1]!.mustFix))),
    row('advice drawn, crawl 1', cells((b) => tally(b.one.every.crawls[0]!.advice))),
    row('advice drawn, crawl 2', cells((b) => tally(b.one.every.crawls[1]!.advice))),
    row('listed problems found, list A', cells((b) => share(b.two.lists.A))),
    row('listed problems found, list B', cells((b) => share(b.two.lists.B))),
    row('of these, medium or higher', cells((b) => share(b.two.mediumUp))),
    row('AI findings that add value', cells((b) => share(b.three.every.ai))),
    row('the same, each defect once', cells((b) => share(b.three.once.ai))),
    row('AI findings: real, trivial, false, unverified', cells((b) => Object.values(b.three.every.labels.ai).join(', '))),
    row('AI findings a code check had said', cells((b) => String(b.three.every.codeSaid))),
    row('anomalies that add value', cells((b) => share(b.three.every.anomalies))),
    ...QUESTIONS.map((question, i) => row(question, cells((b) => fixed(b.four.questions[i]!, 2)))),
    row('part 4 with the summary shown', shown),
    row('sites whose crawls did not end well', cells((b) => b.five.sites.filter((s) => !s.clean).map((s) => s.site).join(', ') || 'none')),
    row('sites whose crawls differ in must fix', cells((b) => b.five.sites.filter((s) => s.same < 1).map((s) => `${s.site} ${fixed(s.same, 2)}`).join(', ') || 'none')),
    row('obstacles met', setupCells(({ who, role }) => String(setupOf(who, role).met.length))),
    row('sum of their weights', setupCells(({ who, role }) => String(setupOf(who, role).weight))),
    row('part 6 without the limit at 0', setupCells(({ who, role }) => fixed(setupOf(who, role).uncapped, 1))),
    '',
    ...REVIEWERS.flatMap((who) => {
      const { setup, controls, spread } = figures.reviewers[who];
      return [
        `## Reviewer ${who}`,
        '',
        `- Obstacles of the build before that no run of the build after met: ${setup.notMetAgain.names.length} of ${setup.notMetAgain.of}. ${setup.notMetAgain.names.join('; ')}`,
        `- Obstacles only the build after met: ${setup.metNewly.length}. ${setup.metNewly.join('; ')}`,
        `- Rows with an earlier label, labelled the same again: ${controls[0]} of ${controls[1]}.`,
        ...spread.map((s) => `- Chance, ${s.site} ${s.variant}: part 2 ${fixed(s.partTwo, 1)}, part 3 ${fixed(s.partThree, 1)}`),
        '',
      ];
    }),
  ].join('\n');
}
