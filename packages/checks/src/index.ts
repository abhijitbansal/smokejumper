import type { CheckPlugin } from '@smokejumper/core';
import { a11y } from './a11y';
import { brokenLinks } from './broken-links';
import { consoleCheck } from './console';
import { content } from './content';
import { duplicateRequests } from './duplicate-requests';
import { failedRequests } from './failed-requests';
import { keyboard } from './keyboard';
import { layout } from './layout';
import { outsideLinks } from './outside-links';
import { overflow } from './overflow';
import { pageBasics } from './page-basics';
import { perf } from './perf';
import { security } from './security';
import { vitals } from './vitals';

export { overflow, consoleCheck, failedRequests, duplicateRequests, a11y, brokenLinks, vitals, perf, security, layout, content, pageBasics, outsideLinks, keyboard };
export { outsideLinksByConfig } from './outside-links';
export { findDuplicateRequests, type DuplicateGroup, type DuplicateLogEntry } from './duplicate-requests';
export const defaultChecks: CheckPlugin[] = [
  overflow,
  duplicateRequests,
  consoleCheck,
  failedRequests,
  a11y,
  brokenLinks,
  vitals,
  perf,
  security,
  layout,
  content,
  pageBasics,
  outsideLinks,
  // last: it presses keys, and only after every other check has read the page (D602)
  keyboard,
];
