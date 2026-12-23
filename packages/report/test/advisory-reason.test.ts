/** A finding that a check lowered says why in its message: the page and the pull request comment must show those words (D454). */
import { describe, expect, it } from 'vitest';
import { renderHtml, renderMarkdown } from '../src/index';
import { finding, report, textOf } from './helpers';

const WHY = 'not gating: the other site may refuse automated browsers; open the page yourself to check';
const url = 'https://stats.example/a.js';
const refused = report([
  finding({
    source: 'failed-requests',
    gating: false,
    severity: 'medium',
    message: `Cross-origin script ${url} failed: 403 (${WHY})`,
    request: { method: 'GET', url, status: 403, resourceType: 'script' },
  }),
]);

describe('the reason why a finding does not gate', () => {
  it('is on the card of the finding in the page', () => {
    expect(textOf(renderHtml(refused))).toContain(WHY);
  });

  // the comment cuts a message at 140 characters, and the reason ends it
  it('is in the pull request comment, whole, after a message too long for its cell', () => {
    const comment = renderMarkdown(refused);
    expect(comment).toContain(WHY);
  });

  const long = 'x'.repeat(200);

  it('leaves the text before it cut as any other message', () => {
    const comment = renderMarkdown(report([finding({ gating: false, message: `${long} (${WHY})` })]));
    expect(comment).toContain(`${'x'.repeat(139)}… (${WHY}) |`);
  });

  it('does not lengthen the cell of a message that only looks like one, with more words than a reason has', () => {
    const comment = renderMarkdown(report([finding({ gating: false, message: `${long} (not gating: ${'y'.repeat(300)})` })]));
    expect(comment).toContain(`${'x'.repeat(139)}… |`);
  });
});
