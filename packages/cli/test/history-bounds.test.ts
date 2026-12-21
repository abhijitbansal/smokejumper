import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/program';
import { entry, pageOf } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { writeDays, type Day } from './compare-world';

/**
 * `history --route` reads the request logs of that route only (design, section 4). The behaviour under test is which files are
 * opened, so readFile is counted; it still reads (a pass-through, not a stub).
 */
const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const counted = ((...args: Parameters<typeof actual.readFile>) => {
    reads.push(String(args[0]));
    return actual.readFile(...args);
  }) as typeof actual.readFile;
  return { ...actual, readFile: counted };
});

beforeEach(() => {
  reads.length = 0;
});

const readsOf = (fragment: string): number => reads.filter((file) => file.includes(fragment)).length;

const logs = { 'requests/a@375.json': [entry()], 'requests/b@375.json': [entry()], 'requests/c@375.json': [entry()] };
const withThreeRoutes = (day: number): Day => ({ day, pages: [pageOf('/a', 375), pageOf('/b', 375), pageOf('/c', 375)], logs });

describe('history --route: which request logs it opens', () => {
  it('opens the logs of the route once for each run and no log of another route', async () => {
    const { cwd } = await writeDays([withThreeRoutes(3), withThreeRoutes(5), withThreeRoutes(9)]);
    reads.length = 0;
    const f = fakeIo(cwd);
    expect(await runCli(['history', '--route', '/a'], f.io)).toBe(0);
    // control: the logs of the route are read, one for each of the three runs
    expect(readsOf('a@375.json')).toBe(3);
    expect(readsOf('b@375.json')).toBe(0);
    expect(readsOf('c@375.json')).toBe(0);
  });

  it('opens no request log without --route', async () => {
    const { cwd } = await writeDays([withThreeRoutes(3), withThreeRoutes(9)]);
    reads.length = 0;
    expect(await runCli(['history'], fakeIo(cwd).io)).toBe(0);
    expect(readsOf('requests')).toBe(0);
  });
});
