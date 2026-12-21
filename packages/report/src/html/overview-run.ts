/**
 * The lower blocks of the Overview: the leaked-secret callout, whether an AI looked (and when the specs were last refreshed by one),
 * and how the run was made.
 */
import { countRun, type Report } from '@smokejumper/core';
import { analysisState, isSecretLeak, reviewedState, reviewState } from '../classify';
import { escapeHtml as e } from '../escape';
import { coverageFacts } from '../review-coverage';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { reviewSentence } from './overview-health';
import { fmtCollected, fmtDuration, panel } from './parts';
import { flaggedSentence } from './tab-anomalies';

/** The callout for a key or token a visitor could read: one entry per fix, and a link to the first. Empty without one. */
export function secretCallout(ctx: PageCtx): string {
  const secrets = ctx.groups.filter((g) => isSecretLeak(g.first));
  const first = secrets[0];
  if (first === undefined) return '';
  const many = secrets.length > 1;
  const title = many ? COPY.overview.secretTitleMany(secrets.length) : COPY.overview.secretTitle;
  const link = many ? COPY.overview.secretLinkMany(secrets.length) : COPY.overview.secretLink;
  const items = secrets
    .map((g) => {
      const rule = g.first.details?.ruleId;
      const what = rule === 'secret-in-url' || rule === 'secret-in-page' ? COPY.overview.secretWhat[rule] : '';
      return `<li><code>${e(g.first.route)}</code> ${e(what)}</li>`;
    })
    .join('');
  return `<aside data-part="secret-callout" aria-labelledby="h-secret"><h2 id="h-secret">${e(title)}</h2><p>${e(COPY.overview.secretLead)}</p><ul>${items}</ul><p><a href="#finding-${e(first.first.id)}">${e(link)}</a></p></aside>`;
}

/** The coverage of a review as one line: what the pack offered, then what the reviewer says it reviewed. Empty without coverage. */
function coverageLine(report: Report): string {
  const coverage = report.review?.coverage;
  if (coverage === undefined) return '';
  const facts = coverageFacts(coverage);
  const sentences = [COPY.review.offered(facts.offeredRoutes, facts.offeredUrls, coverage.widths)];
  if (facts.reviewedRoutes !== null && facts.reviewedUrls !== null) sentences.push(COPY.review.reviewedCount(facts.reviewedRoutes, facts.reviewedUrls));
  return `<br><span class="muted">${e(sentences.join('; '))}</span>`;
}

function analysisSentence(report: Report): string {
  switch (analysisState(report)) {
    case 'analysed':
      return COPY.analysis.analysed(report.analysis?.anomalies.length ?? 0);
    case 'flagged-not-asked':
      return flaggedSentence(report.analysisStats);
    case 'nothing-odd':
      return COPY.analysis.nothingOdd;
    case 'not-computed':
      return COPY.analysis.notComputed;
  }
}

/**
 * The spec-refresh row (D336): how many specs an AI refresh last changed within 90 days of the run, how many longer ago, how many never.
 * Advisory: "stale" only sets an attribute the style reads in the muted ink. No row without spec facts.
 */
function specRefreshRow(ctx: PageCtx): string {
  const specs = ctx.extras.specs ?? [];
  if (specs.length === 0) return '';
  const states = specs.map((s) => reviewedState(s.reviewed?.at, ctx.report.run.startedAt));
  const count = (state: 'fresh' | 'stale' | 'never'): number => states.filter((s) => s === state).length;
  const [fresh, stale, never] = [count('fresh'), count('stale'), count('never')];
  const mark = stale > 0 ? ' data-reviewed="stale"' : fresh > 0 ? ' data-reviewed="fresh"' : '';
  return `<li data-part="spec-refresh"${mark}>${e(COPY.specs.refresh({ total: specs.length, fresh, stale, never }))}</li>`;
}

/** The "Did an AI look?" block: the review, the analysis, and the spec-refresh row when specs are known. */
export function aiStatus(ctx: PageCtx): string {
  const { report } = ctx;
  const review = `<li data-state="${reviewState(report)}"><b>${e(COPY.overview.aiReview)}</b> ${e(reviewSentence(report))}${coverageLine(report)}</li>`;
  const analysis = `<li data-state="${analysisState(report)}"><b>${e(COPY.overview.aiAnalysis)}</b> ${e(analysisSentence(report))}</li>`;
  const body = `<ul class="ai-rows">${review}${analysis}${specRefreshRow(ctx)}</ul>`;
  return `<div data-part="ai-status">${panel(COPY.overview.aiTitle, body, { hint: COPY.hint.ai })}</div>`;
}

type Fact = [name: string, label: string, value: string, title?: string];

/** The screen sizes of the run, each with its name and height where the report records them (D411); widths for one that does not. */
function sizesSaid(widths: readonly number[], screens: Report['run']['screens']): string {
  if (screens === undefined) return `${widths.join(', ')} px`;
  return widths.map((width) => {
    const screen = screens.find((s) => s.width === width);
    return screen === undefined ? `${width} px` : COPY.sizes.withSize(screen);
  }).join(', ');
}

/** The facts of how the run was made, in the order the block shows them; a fact that is not known has no row. */
function facts(report: Report): Fact[] {
  const { run } = report;
  const label = COPY.run.label;
  const widths = countRun(report).widths;
  const list: Fact[] = [
    ['started', label.started, fmtCollected(run.startedAt)],
    ['duration', label.duration, fmtDuration(run.durationMs)],
    ['base-url', label.baseUrl, run.baseURL],
    ['mode', label.mode, run.command ?? run.mode],
  ];
  if (widths.length > 0) list.push(['widths', label.widths, sizesSaid(widths, run.screens)]);
  if (run.crawlAuth !== undefined) list.push(['crawl-auth', label.signIn, COPY.run.crawlAuth(run.crawlAuth)]);
  const git = run.git;
  if (git === null) list.push(['git-unknown', label.git, COPY.run.gitUnknown(run.gitReason)]);
  else if (git !== undefined) {
    list.push(['commit', label.commit, COPY.run.commit(git.commit.slice(0, 7), git.branch), git.commit]);
    if (git.branch !== null) list.push(['branch', label.branch, git.branch]);
    // the uncommitted files, with "dirty", "not checked" and "not compared", are in the Run setup under the masthead (run-setup-body.ts)
  }
  if (run.app !== undefined) list.push(['app-version', label.app, COPY.run.app(run.app.version, run.app.source)]);
  list.push(['tool', label.tool, COPY.run.tool(report.tool.version)]);
  return list;
}

/**
 * The "Run details" block: when, how long, where, and what code the run was made on, with one commit line. The rest of the git
 * state is in the Run setup, and a link says so (finding 8: the git state is not told in three places).
 */
export function runDetails(ctx: PageCtx): string {
  const rows = facts(ctx.report)
    .map(([name, label, value, title]) => `<div data-fact="${name}"><dt>${e(label)}</dt><dd${title === undefined ? '' : ` title="${e(title)}"`}>${e(value)}</dd></div>`)
    .join('');
  const link = `<p data-part="run-setup-link"><a href="#run-setup">${e(COPY.setup.link)}</a></p>`;
  return `<div data-part="run-details">${panel(COPY.overview.detailsTitle, `<dl class="facts">${rows}</dl>${link}`, { hint: COPY.hint.details })}</div>`;
}
