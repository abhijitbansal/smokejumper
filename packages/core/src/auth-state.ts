import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { BrowserContext } from 'playwright';

/** A saved sign-in is a credential: readable by the owner only (D141). */
export const STATE_FILE_MODE = 0o600;

/** What `browserContext.storageState()` returns; `browser.newContext({ storageState })` reads the same shape. */
export type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/**
 * Writes `state` as JSON (2-space indent) to `statePath`: folders created, a new temp file beside it written with
 * STATE_FILE_MODE, then renamed into place. A failure removes the temp file and leaves an existing file as it was.
 */
export async function writeStorageState(statePath: string, state: StorageState): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true });
  // a name nobody can plant a link or a file at beforehand, and `wx` refuses one that is there all the same
  const partial = `${statePath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    // written by us with the final mode, not by Playwright at the process umask and tightened afterwards (F12)
    await writeFile(partial, JSON.stringify(state, null, 2), { mode: STATE_FILE_MODE, flag: 'wx' });
    await rename(partial, statePath);
  } catch (e) {
    await rm(partial, { force: true });
    throw e;
  }
}
