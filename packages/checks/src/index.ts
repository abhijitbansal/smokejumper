import type { CheckPlugin } from '@smokejumper/core';
import { a11y } from './a11y';
import { brokenLinks } from './broken-links';
import { consoleCheck } from './console';
import { duplicateRequests } from './duplicate-requests';
import { failedRequests } from './failed-requests';
import { overflow } from './overflow';
import { perf } from './perf';
import { vitals } from './vitals';

// `perf` is exported but not in `defaultChecks` yet: it joins them once the eval fixtures carry planted perf bugs.
export { overflow, consoleCheck, failedRequests, duplicateRequests, a11y, brokenLinks, vitals, perf };
export { findDuplicateRequests, type DuplicateGroup, type DuplicateLogEntry } from './duplicate-requests';
export const defaultChecks: CheckPlugin[] = [
  overflow,
  duplicateRequests,
  consoleCheck,
  failedRequests,
  a11y,
  brokenLinks,
  vitals,
];
