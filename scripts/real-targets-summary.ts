import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FALSE_POSITIVE_TARGET_PER_20_PAGES, isLive, parseLabels, parseUrlEval, scoreLabels, unmeasuredReasons, type Label, type UrlEval, type UrlFinding } from './eval-url.ts';

const USAGE = 'usage: real-targets-summary.ts <site> <eval-url.json> <labels.json>';
const MAX_MESSAGE_CHARS = 200;

/** One Markdown table cell from text the tool controls (a source name, a severity, a label's fingerprint): no pipe, newline or HTML can leave the cell. */
function cell(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '\\|').replace(/\s*[\r\n]+\s*/g, ' ');
}

/**
 * One code span in a table cell for text a crawled site controls: inside a span no Markdown (link, image, autolink) and no HTML renders.
 * A backtick would end the span, so it becomes an apostrophe; a pipe stays escaped so it cannot end the cell; newlines collapse.
 */
function codeCell(text: string): string {
  return `\`${text.replaceAll('`', "'").replaceAll('|', '\\|').replace(/\s*[\r\n]+\s*/g, ' ')}\``;
}

function truncate(text: string): string {
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

/** The first non-suppressed finding of each fingerprint nobody labelled, by route then fingerprint. */
function unlabelledFindings(summary: UrlEval, labels: Label[]): UrlFinding[] {
  const labelled = new Set(labels.map((l) => l.fingerprint));
  const byFingerprint = new Map<string, UrlFinding>();
  for (const f of summary.findings) {
    if (!isLive(f) || labelled.has(f.fingerprint) || byFingerprint.has(f.fingerprint)) continue;
    byFingerprint.set(f.fingerprint, f);
  }
  return [...byFingerprint.values()].sort((a, b) => a.route.localeCompare(b.route) || a.fingerprint.localeCompare(b.fingerprint));
}

/**
 * The GitHub job summary for one real target: the figures of the crawl, and every finding with no label yet,
 * so a person can add it to `fixtures/real-targets/<site>.labels.json`. `summary` is null when eval wrote no report.
 */
export function renderRealTargetSummary(site: string, summary: UrlEval | null, labels: Label[]): string {
  const lines = [`## Real target: ${site}`, ''];
  if (summary === null) {
    lines.push(`eval wrote no eval-url.json for ${site}; see the job log.`, '');
    return lines.join('\n');
  }
  const score = scoreLabels(summary, labels);
  const rate = score.falsePositivesPer20Pages === null ? 'no rate (no page crawled)' : score.falsePositivesPer20Pages.toFixed(2);
  const unlabelled = unlabelledFindings(summary, labels);
  const live = summary.findings.filter(isLive);
  const distinct = new Set(live.map((f) => f.fingerprint)).size;
  const suppressed = summary.findings.length - live.length;
  // the label figures below count distinct live fingerprints, so this line names the same unit
  lines.push(
    `- URL: ${summary.url}`,
    `- pages checked ${summary.pages} (skipped for the time budget ${summary.skippedPages}), live findings ${live.length} in ${distinct} distinct fingerprint(s) (${suppressed} suppressed), template groups ${summary.templateGroups}`,
    `- wall ${(summary.wallMs / 1000).toFixed(1)} s, ${summary.pagesPerMinute.toFixed(1)} pages per minute`,
  );
  if (score.measured) {
    // both label files start empty (D169): while a finding has no label the rate counts only the labelled false positives
    const lowerBound = score.unlabelled > 0 ? ` (lower bound: ${score.unlabelled} unlabelled)` : '';
    lines.push(
      `- labels: ${score.falsePositives} false positive${score.falsePositives === 1 ? '' : 's'}, ${score.real} real, ${score.unlabelled} unlabelled`,
      `- false positives per 20 pages: ${rate} (target: under ${FALSE_POSITIVE_TARGET_PER_20_PAGES}); ${score.targetMet ? 'target met' : 'target NOT met'}${lowerBound}`,
      '',
    );
  } else {
    // a crawl that stopped early or lost a check found less than the site holds: no rate, no verdict
    lines.push(`- **not measured: the crawl did not complete (${unmeasuredReasons(summary).join('; ')});the figures cover the pages and checks that ran, so there is no false-positive rate and no target verdict**`, '');
  }
  if (unlabelled.length === 0) {
    lines.push('All findings are labelled.', '');
  } else {
    lines.push(
      `### ${unlabelled.length} finding${unlabelled.length === 1 ? '' : 's'} to label`,
      '',
      `Add each to \`fixtures/real-targets/${site}.labels.json\` as \`{ "fingerprint": "<fingerprint>", "label": "real" }\` or \`"false-positive"\`.`,
      '',
      '| fingerprint | severity | source | route | message |',
      '| --- | --- | --- | --- | --- |',
      ...unlabelled.map((f) => `| \`${cell(f.fingerprint)}\` | ${cell(f.severity)} | ${cell(f.source)} | ${codeCell(f.route)} | ${codeCell(truncate(f.message))} |`),
      '',
    );
  }
  if (score.unknownLabels.length > 0) {
    lines.push('### Labels matching no finding in this run', '', ...score.unknownLabels.map((fp) => `- \`${cell(fp)}\``), '');
  }
  return lines.join('\n');
}

function readJson(path: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (e) {
    return { error: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : `${path}: ${(e as Error).message}` };
  }
}

/** Prints the summary Markdown. Exit 2 for a wrong argument list, an unreadable labels file or an unreadable report. */
function main(argv: string[]): number {
  if (argv.length !== 3) {
    console.error(USAGE);
    return 2;
  }
  const [site, reportPath, labelsPath] = argv as [string, string, string];
  const rawLabels = readJson(labelsPath);
  if ('error' in rawLabels) {
    console.error(`real-targets-summary: cannot read labels file ${labelsPath}: ${rawLabels.error}`);
    return 2;
  }
  const labels = parseLabels(rawLabels.value);
  if ('error' in labels) {
    console.error(`real-targets-summary: ${labelsPath}: ${labels.error}`);
    return 2;
  }
  const report = readJson(reportPath);
  if ('error' in report && report.error !== 'missing') {
    console.error(`real-targets-summary: cannot read the report: ${report.error}`);
    return 2;
  }
  let summary: UrlEval | null = null;
  if ('value' in report) {
    const parsed = parseUrlEval(report.value);
    if ('error' in parsed) {
      console.error(`real-targets-summary: cannot read the report: ${reportPath}: ${parsed.error}`);
      return 2;
    }
    summary = parsed.summary;
  }
  console.log(renderRealTargetSummary(site, summary, labels.labels));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
