/** The two lines that delimit the anomalies block of a Markdown summary (D269). No import: `markdown.ts` takes them from here. */
export const ANOMALIES_START = '<!-- smokejumper:anomalies -->';
export const ANOMALIES_END = '<!-- /smokejumper:anomalies -->';

const FOOTER_LINE_START = '<sub>smokejumper ';

/**
 * `summary` with `block` in place of an earlier block, else before the footer line, else at the end. Pure text: every
 * other byte of `summary` (a draft's <details>, the footer) comes back as it was.
 */
export function spliceAnomalies(summary: string, block: string): string {
  const start = summary.indexOf(ANOMALIES_START);
  const end = start === -1 ? -1 : summary.indexOf(ANOMALIES_END, start + ANOMALIES_START.length);
  if (start !== -1 && end !== -1) return summary.slice(0, start) + block + summary.slice(end + ANOMALIES_END.length);
  // the last footer line: the newline before it (or the very start of the text) is where the block goes
  const footer = summary.lastIndexOf(`\n${FOOTER_LINE_START}`);
  if (footer !== -1) return `${summary.slice(0, footer).trimEnd()}\n\n${block}\n\n${summary.slice(footer + 1)}`;
  if (summary.startsWith(FOOTER_LINE_START)) return `${block}\n\n${summary}`;
  return `${summary.trimEnd()}\n\n${block}\n`;
}
