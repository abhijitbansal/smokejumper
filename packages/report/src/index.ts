export { renderJson } from './json';
export { renderHtml } from './html';
export type { NetworkCall, NetworkPage, NetworkSummary, RouteSpecFacts, PerfConfigFacts, ReportExtras } from './html/extras';
export { escapeHtml } from './escape';
export { COMMENT_MARKER, GitHubError, upsertPrComment, readPullRequestContext, type UpsertPrCommentOptions } from './github';
export { renderJunit } from './junit';
export { renderMarkdown, renderAnomaliesMarkdown, type MarkdownOptions } from './markdown';
export { ANOMALIES_START, ANOMALIES_END, spliceAnomalies } from './anomalies';
export { REVIEW_START, REVIEW_END, renderReviewLine, spliceReview } from './review-line';
