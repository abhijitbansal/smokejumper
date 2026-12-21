import { describe, expect, it } from 'vitest';
import { COPY, PREVIOUS_SCAN_FOLDERS } from '@smokejumper/report';
import { SCAN_FOLDERS, SCAN_MATCHES } from '../src/compare/scan';

describe('the sentence of the page about the scan of earlier runs', () => {
  it('names the number of run folders that the scan opens, not the number of runs it keeps', () => {
    expect(PREVIOUS_SCAN_FOLDERS).toBe(SCAN_FOLDERS);
    expect(COPY.performance.previousNone['no-earlier-run']).toContain(`${SCAN_FOLDERS} newest run folders`);
    expect(COPY.performance.previousNone['no-earlier-run']).not.toContain(`${SCAN_MATCHES} newest`); // control: 20 is what it keeps, and the two differ
    expect(SCAN_FOLDERS).not.toBe(SCAN_MATCHES);
  });
});
