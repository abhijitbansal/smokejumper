import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { addFindingPictures, type PictureRun } from '../src/finding-pictures';
import type { RunOutcome } from '../src/types';

const findings = (count: number): RunOutcome['findings'] =>
  Array.from({ length: count }, (_, i) => ({
    checkId: 'a11y', severity: 'high' as const, gating: false, message: 'm', target: `rule ${i}`, selector: `#n${i}`,
    route: '/p', url: 'http://x/p', viewport: 375, evidence: {},
  }));

/**
 * A page whose elements all sit at one place. `keeps` is what taking the marks off answers: false for a page that had
 * already removed them. `shoot` is the screenshot.
 */
function fakePage(keeps: boolean, shoot: (path: string) => Promise<void>): Page {
  const measure = { left: 10, top: 10, right: 60, bottom: 60, docWidth: 375, docHeight: 800, screenWidth: 375 };
  return {
    locator: () => ({ first: () => ({ evaluate: async () => measure }) }),
    evaluate: async () => keeps,
    screenshot: async ({ path }: { path: string }) => shoot(path),
  } as unknown as Page;
}

const runOn = (page: Page, runDir: string, over: Partial<PictureRun> = {}): PictureRun => ({
  page, runDir, route: '/p', width: 375, pass: 'p@375', suffix: '', readMs: 1000, onStall: () => undefined, warn: () => undefined, ...over,
});

describe('the bounds of the picture step', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const runFolder = async (): Promise<string> => {
    const runDir = await makeTempDir('sj-pic-unit-');
    await mkdir(join(runDir, 'screenshots'));
    return runDir;
  };

  it('stops after 40 tries on a page that takes the marks off, and keeps no file', async () => {
    const runDir = await runFolder();
    const written: string[] = [];
    const page = fakePage(false, async (path) => {
      await writeFile(path, 'png');
      written.push(path);
    });
    const result = await addFindingPictures(findings(100), runOn(page, runDir));
    expect(written).toHaveLength(40);
    expect(written.filter((path) => existsSync(path))).toEqual([]);
    expect(result.map((f) => f.evidence)).toEqual(findings(100).map((f) => f.evidence));
  });

  it('takes no further picture once the step has used three times the read bound, and says so', async () => {
    vi.useFakeTimers();
    const warnings: string[] = [];
    const page = fakePage(true, () => new Promise((resolve) => setTimeout(resolve, 900)));
    const done = addFindingPictures(findings(10), runOn(page, '/nowhere', { warn: (w) => warnings.push(w) }));
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await done;
    // the pictures start at 0, 900, 1800 and 2700 ms; at 3600 ms the 3000 ms are used up
    expect(result.filter((f) => f.evidence.pictures !== undefined).map((f) => f.selector)).toEqual(['#n0', '#n1', '#n2', '#n3']);
    expect(warnings).toEqual(['no more pictures of findings were taken: they had used 3 s']);
  });

  it('deletes the file of a picture that finishes after its time ran out', async () => {
    const runDir = await runFolder();
    let file = '';
    let finish: () => Promise<void> = async () => undefined;
    // the screenshot is held until the test lets it end, so that it surely ends after the bound, whatever the machine does
    const page = fakePage(true, (path) => new Promise((resolve) => {
      file = path;
      finish = async () => {
        await writeFile(path, 'png');
        resolve();
      };
    }));
    let stalls = 0;
    const result = await addFindingPictures(findings(1), runOn(page, runDir, { readMs: 20, onStall: () => void stalls++ }));
    expect(stalls).toBe(1);
    expect(result[0]!.evidence).toEqual({});
    await finish();
    await vi.waitFor(() => expect(existsSync(file)).toBe(false));
  });
});
