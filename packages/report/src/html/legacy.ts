/**
 * The section bodies of the 0.1.0 report page, moved here unchanged so the split into modules and the tabbed shell
 * (v0.2 P6 Task 2) change no byte of any section. Each tab task of the redesign replaces one of these bodies
 * (Overview and Findings by Tasks 4 and 5, Performance and Routes by Tasks 6 and 7, Anomalies and Review by Task 9);
 * the old tests of `render.test.ts`, `grouping.test.ts` and `anomalies.test.ts` prove the move kept every section.
 */
import type { Finding, Report } from '@smokejumper/core';
import { crashMessage } from '../crash';
import { escapeHtml as e, relativeHref } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import { incompleteCauses, joinCauses } from '../incomplete';
import type { PageCtx } from './context';
import { evidenceLinks, isRunPath, panel, scrollTable } from './parts';

const VITALS: Record<string, { label: string; unit: string }> = {
  lcpMs: { label: 'LCP', unit: ' ms' },
  cls: { label: 'CLS', unit: '' },
  inpMs: { label: 'INP', unit: ' ms' },
  ttfbMs: { label: 'TTFB', unit: ' ms' },
};

/** One line per vital, with its unit; `not measured` for a vital the page never reported. */
function vitalsCell(metrics: Record<string, number | null>): string {
  return Object.entries(metrics)
    .map(([key, value]) => {
      const known = VITALS[key];
      const reading = value === null ? 'not measured' : `${value}${known?.unit ?? ''}`;
      return e(`${known?.label ?? key} ${reading}`);
    })
    .join('<br>');
}

/** A link to the axe rule's documentation, only for an https URL. */
function helpLink(f: Finding): string {
  const url = f.details?.helpUrl;
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return '';
  return ` <a href="${e(url)}" rel="noopener noreferrer">rule help</a>`;
}

function routeCell(g: FindingGroup): string {
  const seen = seenOn(g);
  if (seen === null) return `<code>${e(g.first.route)}</code>`;
  const items = g.members
    .map((m) => `<li><code>${e(m.route)}</code> <span class="muted">${e(m.viewports.join(', '))} px, id <code>${e(m.id)}</code></span></li>`)
    .join('');
  return `<details><summary>${e(seen)}</summary><ul>${items}</ul></details>`;
}

function findingRow(g: FindingGroup): string {
  const f = g.first;
  const target = f.selector
    ? `<code title="${e(f.selector)}">${e(f.selector)}</code>`
    : f.request
      ? `<code>${e(f.request.method)} ${e(f.request.url)}${f.request.status ? ` ${e(f.request.status)}` : ''}</code>`
      : '';
  // the note belongs to the first member; on a row whose status is not `suppressed` it would contradict the status
  const note = f.suppression && g.status === 'suppressed' ? `<br><span class="muted">suppressed: ${e(f.suppression.reason ?? f.suppression.pattern)}</span>` : '';
  return `<tr id="finding-${e(f.id)}"><td>${e(g.severity)}</td><td>${g.gating ? 'gates' : e(g.status)}</td><td>${e(f.source)}</td><td>${routeCell(g)}</td><td>${e(g.viewports.join(', '))}</td><td>${e(f.message)}${helpLink(f)}${note}</td><td>${target}</td><td>${evidenceLinks(f.evidence)}</td><td><code>${e(f.id)}</code></td></tr>`;
}

/** A gating row as a card: what failed, where, and the way to the evidence. */
function findingCard(g: FindingGroup): string {
  const f = g.first;
  const seen = seenOn(g);
  return `<li class="card"><h3>${e(f.source)} <span class="muted">${e(g.severity)}</span></h3><p>${e(f.message)}${helpLink(f)}</p><p><code>${e(f.route)}</code> <span class="muted">${seen ? `${e(seen)}, ` : ''}${e(g.viewports.join(', '))} px</span></p><p>${evidenceLinks(f.evidence, false)}</p></li>`;
}

/**
 * The first screen: why the run is INCOMPLETE (a crashed run names its error before any gating
 * card; an exit 3 run names its causes in place of "No gating findings."), then the gating cards.
 */
function attention(report: Report, gatingGroups: readonly FindingGroup[]): string {
  const cards = gatingGroups.length === 0 ? '' : `<ul class="cards">${gatingGroups.map(findingCard).join('')}</ul>`;
  const none = '<p>No gating findings.</p>';
  switch (report.summary.exitCode) {
    case 2:
      return `<p>The run stopped early after an error: ${e(crashMessage(report) ?? 'see the warnings')}.</p>${cards === '' ? none : cards}`;
    case 3:
      return `<p>No gating findings, but ${e(joinCauses(incompleteCauses(report)))}.</p>${cards}`;
    default:
      return cards === '' ? none : cards;
  }
}

type Review = NonNullable<Report['review']>;

/**
 * The agent's verdicts on invariants no model judged (D236): one row per verdict, in the same cell classes as the findings
 * table (route and verdict never wrap, the texts break only at spaces). Apart from the CLI judge's own Judgments section.
 */
function reviewJudgmentsTable(judgments: readonly NonNullable<Review['judgments']>[number][]): string {
  if (judgments.length === 0) return '';
  const rows = judgments
    .map((j) => `<tr><td class="nowrap"><code>${e(j.route)}</code></td><td class="review-text">${e(j.invariant)}</td><td class="nowrap">${e(j.verdict)}</td><td class="review-text">${e(j.reason)}</td><td class="review-text">${j.evidence === undefined ? '' : e(j.evidence)}</td></tr>`)
    .join('');
  const table = `<table><caption>${e(judgments.length)} ${judgments.length === 1 ? 'verdict' : 'verdicts'} on invariants, judged by the reviewer</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col">Invariant</th><th scope="col" class="nowrap">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return scrollTable('AI review judgments table', table);
}

/** The advisory review an agent attached with `review --ingest` (D233): one row per finding, then one per judgment, never counted in the verdict. */
function reviewSection(review: Review): string {
  const by = [review.reviewer.model, review.reviewer.harness].filter((x): x is string => x !== undefined);
  const who = by.length === 0 ? 'Reviewer not named' : `Reviewed by ${by.map(e).join(' in ')}`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">${who}, attached ${e(review.ingestedAt)}.</p>`;
  const judgments = reviewJudgmentsTable(review.judgments ?? []);
  if (review.findings.length === 0) {
    // a judge-only attach (D236) holds no findings because the routes were not reviewed, not because the reviewer found nothing
    const none = (review.judgments ?? []).length > 0 ? 'No page findings are attached; the verdicts on the invariants follow.' : 'The reviewer found nothing to report.';
    return panel('AI review (advisory)', `${intro}<p>${none}</p>${judgments}`);
  }
  // The page lets any word break anywhere (`overflow-wrap:anywhere`), which also shrinks a column's minimum width to one
  // letter, so a table that must fit 1100 px broke words one or two letters per line (field test at 1280 px). Route and
  // kind are short and never wrap (`.nowrap`, header cells too); title, detail and evidence get a minimum width and break
  // only at a space (`.review-text`), or inside a word only when one word is longer than the cell (a long URL).
  const rows = review.findings
    .map((f) => {
      const kind = `${e(f.category)} · ${e(f.severity)} · ${e(f.confidence)} conf · ${f.viewport === undefined ? 'all widths' : `${e(f.viewport)} px`}`;
      return `<tr><td class="nowrap"><code>${e(f.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(f.title)}</td><td class="review-text">${e(f.detail)}${f.suggestion === undefined ? '' : `<p>Suggestion: ${e(f.suggestion)}</p>`}</td><td class="review-text">${e(f.evidence)}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${e(review.findings.length)} ${review.findings.length === 1 ? 'finding' : 'findings'} from a review of the pages (the code checks' findings are above)</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Detail</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('AI review (advisory)', `${intro}${scrollTable('AI review table', table)}${judgments}`);
}

type Analysis = NonNullable<Report['analysis']>;

/** A cite is a flag id of the pack (`F3`) or a file of the run, relative to it; only a plain run path becomes a link. */
const citeLink = (cite: string): string => (!/^F\d+$/.test(cite) && isRunPath(cite) ? `<a href="${relativeHref(cite)}">${e(cite)}</a>` : e(cite));

/** The advisory analysis an agent attached with `analyze --ingest` (D269): one row per anomaly, never counted in the verdict. Same cell classes as the review table. */
function anomaliesSection(analysis: Analysis): string {
  const { model, harness } = analysis.reviewer;
  const who = model !== undefined && harness !== undefined ? `${e(model)} (${e(harness)})` : e(model ?? harness ?? 'an agent');
  const against = analysis.compare === null ? 'not compared with an earlier run' : `compared with <code>${e(analysis.compare)}</code>`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">Analysis of the network and performance statistics of this run by ${who}, attached ${e(analysis.ingestedAt)}; ${against}.</p>`;
  const found = analysis.anomalies;
  if (found.length === 0) return panel('Anomalies (advisory)', `${intro}<p>The analysis found no anomalies.</p>`);
  const rows = found
    .map((a) => {
      const kind = `${e(a.kind)} · ${e(a.severity)} · ${e(a.confidence)} conf · ${a.viewport === undefined ? 'all widths' : `${e(a.viewport)} px`}`;
      return `<tr><td class="nowrap"><code>${e(a.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(a.title)}</td><td class="review-text">${e(a.evidence)}<p>Suggestion: ${e(a.suggestion)}</p></td><td class="review-text">${a.cites.map(citeLink).join(' · ')}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${found.length === 1 ? '1 anomaly' : `${e(found.length)} anomalies`}</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Evidence</th><th scope="col">Cites</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Anomalies (advisory)', `${intro}${scrollTable('Anomalies table', table)}`);
}

const scoreCell = (score: number | null): string => `<td>${score === null ? 'n/a' : e(Math.round(score * 100))}</td>`;

/** One row per route that has a Lighthouse run (`--lighthouse`): the four scores as 0 to 100 and the largest savings. Empty when none has. */
function lighthouseSection(pages: Report['pages']): string {
  const rows = pages
    .flatMap((p) => (p.lighthouse ? [{ page: p, lh: p.lighthouse }] : []))
    .map(({ page, lh }) => {
      const opportunities = lh.opportunities.length === 0 ? 'none' : `<ul>${lh.opportunities.map((o) => `<li>${e(o.title)} (${e(o.savingsMs)} ms)</li>`).join('')}</ul>`;
      const s = lh.scores;
      return `<tr><td><code>${e(page.route)}</code></td><td>${e(lh.formFactor)}</td>${scoreCell(s.performance)}${scoreCell(s.accessibility)}${scoreCell(s.bestPractices)}${scoreCell(s.seo)}<td>${opportunities}</td><td><a href="${relativeHref(lh.report)}">report</a></td></tr>`;
    })
    .join('');
  if (rows === '') return '';
  const table = `<table><caption>Lighthouse scores, 0 to 100, one row per route</caption><thead><tr><th scope="col">Route</th><th scope="col">Form factor</th><th scope="col">Performance</th><th scope="col">Accessibility</th><th scope="col">Best practices</th><th scope="col">SEO</th><th scope="col">Opportunities</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Lighthouse (advisory)', `<p class="muted">One Lighthouse run per route, not a median: scores vary between runs. Never gating.</p>${scrollTable('Lighthouse table', table)}`);
}

/** Overview: Needs attention, the header counts of 0.1.0 (they sat in the header), Summary, Warnings, New routes, Impact. */
export function legacyOverview(ctx: PageCtx): string {
  const { report } = ctx;
  const s = report.summary;
  const parts: string[] = [];

  parts.push(panel('Needs attention', attention(report, ctx.groups.filter((g) => g.gating))));

  parts.push(
    `<ul class="counts" aria-label="Counts"><li><strong>${e(s.gating)}</strong> gating</li><li><strong>${e(s.new)}</strong> new</li><li><strong>${e(s.baseline)}</strong> baseline</li><li><strong>${e(s.suppressed)}</strong> suppressed</li><li><strong>${e(s.pages)}</strong> pages</li><li><strong>${e(s.flows.failed)}</strong> flows failed</li><li><strong>${e(s.judgments.fail)}</strong> judgments failed (advisory)</li></ul>`,
  );

  parts.push(
    panel(
      'Summary',
      `<dl><dt>Mode</dt><dd>${e(report.run.mode)}</dd><dt>Base URL</dt><dd><code>${e(report.run.baseURL)}</code></dd><dt>Started</dt><dd>${e(report.run.startedAt)}</dd><dt>Duration</dt><dd>${e(report.run.durationMs)} ms</dd><dt>Pages</dt><dd>${e(s.pages)}</dd><dt>Findings</dt><dd>${e(s.findings)} (${e(s.gating)} gating, ${e(s.new)} new, ${e(s.baseline)} baseline, ${e(s.suppressed)} suppressed)</dd><dt>Flows</dt><dd>${e(s.flows.passed)} passed, ${e(s.flows.healed)} healed, ${e(s.flows.failed)} failed, ${e(s.flows.skipped)} skipped</dd><dt>Model</dt><dd>${e(s.modelCalls)} calls, $${e(s.costUsd.toFixed(4))}</dd><dt>Exit code</dt><dd>${e(s.exitCode)}</dd></dl>`,
    ),
  );

  if (report.warnings.length > 0) {
    parts.push(panel('Warnings', `<ul>${report.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>`));
  }

  if (report.newRoutes.length > 0) {
    parts.push(panel('New routes', `<ul>${report.newRoutes.map((r) => `<li><code>${e(r)}</code></li>`).join('')}</ul>`));
  }

  if (report.impact) {
    const i = report.impact;
    parts.push(
      panel(
        'Impact',
        `<p>${i.escalated ? 'Escalated: all specs run.' : `${e(i.affected.length)} spec(s) affected.`}</p><ul>${Object.entries(i.reason)
          .map(([spec, files]) => `<li>${e(spec)}: ${files.map((f) => `<code>${e(f)}</code>`).join(', ')}</li>`)
          .join('')}</ul>${i.escalations.length ? `<ul>${i.escalations.map((x) => `<li>${e(x.rule)}: <code>${e(x.file)}</code> ${e(x.detail)}</li>`).join('')}</ul>` : ''}`,
      ),
    );
  }

  return parts.join('\n');
}

/** Findings: the table of every finding, one row per group. */
export function legacyFindings(ctx: PageCtx): string {
  const { report, groups } = ctx;
  return panel(
    'Findings',
    report.findings.length === 0
      ? '<p>No findings.</p>'
      : scrollTable(
          'Findings table',
          `<table><caption>${e(report.findings.length)} findings in ${e(groups.length)} ${groups.length === 1 ? 'row' : 'rows'}, gating first (a defect that repeats on several routes is one row; report.json lists every finding)</caption><thead><tr><th scope="col">Severity</th><th scope="col">Status</th><th scope="col">Check</th><th scope="col">Route</th><th scope="col">Viewports</th><th scope="col">Message</th><th scope="col">Element or request</th><th scope="col">Evidence</th><th scope="col">Id</th></tr></thead><tbody>${groups.map(findingRow).join('')}</tbody></table>`,
        ),
  );
}

/** Routes: the page passes, then the flows. */
export function legacyRoutes(ctx: PageCtx): string {
  const { report } = ctx;
  const parts: string[] = [];

  const pageRows = report.pages
    .map(
      (p) =>
        `<tr><td><code>${e(p.route)}</code></td><td>${e(p.viewport)}</td><td>${e(p.kind)}</td><td>${p.skipped ? `skipped (${e(p.skipped)})` : e(p.status ?? 'no response')}${p.incomplete && p.incomplete.length > 0 ? `<br><strong>incomplete: ${e(p.incomplete.join(', '))}</strong>` : ''}</td><td>${e(p.durationMs)} ms</td><td>${vitalsCell(p.metrics)}</td><td>${evidenceLinks({ screenshot: p.screenshot, trace: p.trace, requestLog: p.requestLog }, true, p.screenshotFull)}</td></tr>`,
    )
    .join('');
  parts.push(
    panel(
      'Pages',
      scrollTable('Pages table', `<table><caption>${e(report.pages.length)} page passes</caption><thead><tr><th scope="col">Route</th><th scope="col">Viewport</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Time</th><th scope="col">Vitals</th><th scope="col">Evidence</th></tr></thead><tbody>${pageRows}</tbody></table>`),
    ),
  );

  if (report.flows.length > 0) {
    const rows = report.flows
      .map((f) => {
        const expectation = f.expect
          ? `<p>Expect: ${e(f.expect.text)}: ${e(f.expect.status)}</p>${f.expect.error ? `<p>${e(f.expect.error)}</p>` : ''}${f.expect.proposed === undefined ? '' : `<details><summary>Proposed expectation</summary><pre>${e(JSON.stringify(f.expect.proposed, null, 2))}</pre></details>`}`
          : '';
        return `<tr><td><code>${e(f.route)}</code></td><td>${e(f.flowId)}</td><td>${e(f.viewport)}</td><td>${e(f.status)}${f.flaky === true ? ' <span class="muted">(flaky: passed on a retry)</span>' : ''}</td><td><ol>${f.steps.map((st) => `<li>${e(st.text)}: ${e(st.status)}${st.resolvedBy ? ` (${e(st.resolvedBy)})` : ''}${st.error ? ` ${e(st.error)}` : ''}</li>`).join('')}</ol>${expectation}${f.error ? `<p>${e(f.error)}</p>` : ''}</td></tr>`;
      })
      .join('');
    parts.push(
      panel(
        'Flows',
        scrollTable('Flows table', `<table><caption>Flow results</caption><thead><tr><th scope="col">Route</th><th scope="col">Flow</th><th scope="col">Viewport</th><th scope="col">Status</th><th scope="col">Steps</th></tr></thead><tbody>${rows}</tbody></table>`),
      ),
    );
  }

  return parts.join('\n');
}

/** Performance: the Lighthouse section, or nothing. */
export function legacyPerformance(ctx: PageCtx): string {
  return lighthouseSection(ctx.report.pages);
}

/** Anomalies: the analysis of `analyze --ingest`, or nothing. */
export function legacyAnomalies(ctx: PageCtx): string {
  return ctx.report.analysis ? anomaliesSection(ctx.report.analysis) : '';
}

/** Review: the CLI judge's Judgments, the agent's AI review, then the drafts written for new routes. */
export function legacyReview(ctx: PageCtx): string {
  const { report } = ctx;
  const parts: string[] = [];

  if (report.judgments.length > 0) {
    const rows = report.judgments
      .map((j) => `<tr><td><code>${e(j.route)}</code></td><td>${e(j.invariant)}</td><td>${e(j.verdict)}</td><td>${e(j.reason)}</td><td>${evidenceLinks(j.evidence)}</td></tr>`)
      .join('');
    parts.push(
      panel(
        'Judgments',
        `<p class="muted">Advisory only; never gating.</p>${scrollTable('Judgments table', `<table><caption>Invariant judgments</caption><thead><tr><th scope="col">Route</th><th scope="col">Invariant</th><th scope="col">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`)}`,
      ),
    );
  }

  if (report.review) parts.push(reviewSection(report.review));

  if (report.drafts && report.drafts.length > 0) {
    const items = report.drafts
      .map((d) => `<li><code>${e(d.route)}</code>: <a href="${relativeHref(d.file)}">${e(d.file)}</a> <span class="muted">(${e(d.drafted)})</span></li>`)
      .join('');
    parts.push(panel('Drafts', `<ul>${items}</ul>`));
  }

  return parts.join('\n');
}
