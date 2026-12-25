import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVIEWERS, readJson, type Reviewer, type Scoring } from './config.ts';
import { isWholeAnswer, type SiteLabels } from './labels.ts';
import { brokenSeals, seal } from './seal.ts';

/**
 * Part 4 with the summary shown (P44). The score is judged without the summary of a report, because the build before has none.
 * The reports as the user gets them wait under the seal of the lead, and are laid out only when both reviewers have finished:
 *   lead/sealed/shown/<site>/<letter>/<run>/   the reports with their summary, of the builds that write one
 *   shown/                                     the copy that the reviewers read, made by `show`
 *   labels-shown/A, labels-shown/B             their five answers for each of them
 */

// the markers the tool writes round the summary, in the page and in Markdown (`packages/report/src/ai-summary.ts`)
const SUMMARY = /<!-- smokejumper:summary:start -->[^]*?<!-- smokejumper:summary:end -->\n?/g;
const TRACE = 'smokejumper:summary:';

// the copy for sharing holds report.json, the logs and the page texts packed in its own page: the summary, and the build, unread by any search
const PACKED = /<script type="text\/plain" data-sc-file="[^"]*" data-sc-type="[^"]*" data-sc-gzip>[^<]*<\/script>\n?/g;
/** The page without the files packed in it, which nobody could check for what tells the build. The pictures stay. */
export function withoutPacked(text: string, name: string): string {
  const cut = text.replace(PACKED, '');
  // what is left of the packed files is pictures
  if (/<script(?=[^>]*\sdata-sc-file=)(?![^>]*\sdata-sc-type="image\/)/.test(cut)) throw new Error(`${name}: a packed file is left in the page`);
  return cut;
}

export const hasSummary = (text: string): boolean => text.includes(TRACE);

/** The report without its summary, as the tool writes it when there is none. */
export function withoutSummary(text: string, name: string): string {
  const cut = text.replace(SUMMARY, '');
  if (hasSummary(cut)) throw new Error(`${name}: a part of the summary is left after it was taken out`);
  return cut;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const waiting = (scoring: Scoring): string => join(scoring.folder, 'lead', 'sealed', 'shown');
const laid = (scoring: Scoring): string => join(scoring.folder, 'shown');
const labelsOf = (scoring: Scoring, who: Reviewer): string => join(scoring.folder, 'labels-shown', who);
const sealOf = (scoring: Scoring, name: string): string => join(scoring.folder, 'lead', `${name}.sha256`);

/** A build of this sitting writes a summary, so the five questions are answered a second time. */
export const isAskedAgain = (scoring: Scoring): boolean => existsSync(waiting(scoring));
export const isShown = (scoring: Scoring): boolean => existsSync(laid(scoring));

/** Lays the reports with their summary out, once, after the labels of both reviewers are sealed. */
export function show(scoring: Scoring): number {
  if (!isAskedAgain(scoring)) throw new Error('no report of this sitting has a summary: there is nothing to show');
  for (const name of ['shown', 'labels-shown']) if (existsSync(join(scoring.folder, name))) throw new Error(`${name} exists: the reports are shown once`);
  // whoever has seen the summary cannot judge the report without it any more
  const open = REVIEWERS.flatMap((who) => brokenSeals(join(scoring.folder, 'labels', who), sealOf(scoring, who)).map((problem) => `${who}: ${problem}`));
  if (open.length > 0) throw new Error(`the labels of both reviewers are sealed first: ${open.slice(0, 5).join(', ')}`);
  const changed = brokenSeals(join(scoring.folder, 'lead', 'sealed'), sealOf(scoring, 'lead'));
  if (changed.length > 0) throw new Error(`the seal "lead" does not hold: ${changed.slice(0, 5).join(', ')}`);
  const work = `${laid(scoring)}.new`;
  rmSync(work, { recursive: true, force: true });
  cpSync(waiting(scoring), work, { recursive: true });
  const brief = readFileSync(join(HERE, 'briefs', 'reviewer-shown.md'), 'utf8');
  writeFileSync(join(work, 'BRIEF-shown.md'), brief.replaceAll('{{SHOWN}}', laid(scoring)).replaceAll('{{LABELS}}', join(scoring.folder, 'labels-shown')).replaceAll('{{SITES}}', scoring.sites.map((site) => site.id).join(', ')));
  const files = seal(work, sealOf(scoring, 'shown')).length;
  for (const who of REVIEWERS) mkdirSync(labelsOf(scoring, who), { recursive: true });
  renameSync(work, laid(scoring));
  return files;
}

type Answers = NonNullable<SiteLabels['clarityShown']>;
const answersFile = (scoring: Scoring, who: Reviewer, site: string): string => join(labelsOf(scoring, who), `${site}.json`);

/** What is missing or wrong in the second answers of one reviewer, one line each. */
export function shownProblems(scoring: Scoring, who: Reviewer): string[] {
  if (!isShown(scoring)) return ['the reports with their summary are not laid out yet: `show`'];
  return scoring.sites.flatMap(({ id }) => {
    const file = answersFile(scoring, who, id);
    if (!existsSync(file)) return [`shown: there is no file ${id}.json`];
    const answers = readJson<{ clarityShown?: Answers }>(file).clarityShown;
    const letters = readdirSync(join(waiting(scoring), id)).filter((name) => /^[A-Z]$/.test(name));
    return letters.filter((letter) => !isWholeAnswer(answers?.[letter])).map((letter) => `shown: ${id}: clarityShown ${letter}: five numbers from 0 to 3 are needed`);
  });
}

export function sealShown(scoring: Scoring, who: Reviewer): number {
  const problems = shownProblems(scoring, who);
  if (problems.length > 0) throw new Error(`the second answers of ${who} are not complete, so they are not sealed:\n  ${problems.join('\n  ')}`);
  return seal(labelsOf(scoring, who), sealOf(scoring, `shown-${who}`)).length;
}

/** What keeps the second answers from being counted; nothing when no report has a summary. */
export function shownBroken(scoring: Scoring): string[] {
  if (!isAskedAgain(scoring)) return [];
  const folders: Array<[string, string]> = [['shown', laid(scoring)], ...REVIEWERS.map((who): [string, string] => [`shown-${who}`, labelsOf(scoring, who)])];
  const broken = folders.flatMap(([name, folder]) => {
    const problems = brokenSeals(folder, sealOf(scoring, name));
    return problems.length === 0 ? [] : [`the seal "${name}" does not hold: ${problems.slice(0, 5).join(', ')}`];
  });
  return broken.length > 0 ? broken : REVIEWERS.flatMap((who) => shownProblems(scoring, who).map((problem) => `${who}: ${problem}`));
}

/** The second answers of one reviewer for one site, to stand beside the first. */
export const shownAnswers = (scoring: Scoring, who: Reviewer, site: string): Pick<SiteLabels, 'clarityShown'> =>
  isAskedAgain(scoring) ? { clarityShown: readJson<{ clarityShown: Answers }>(answersFile(scoring, who, site)).clarityShown } : {};
