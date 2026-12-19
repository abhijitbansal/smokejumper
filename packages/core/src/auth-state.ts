import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { BrowserContext } from 'playwright';

/** A saved sign-in is a credential: readable by the owner only (D141). */
export const STATE_FILE_MODE = 0o600;
/** The folder made for it (`.auth/`) is the owner's alone (F9, third security review of auth). */
const STATE_FOLDER_MODE = 0o700;

/** What `browserContext.storageState()` returns; `browser.newContext({ storageState })` reads the same shape. */
export type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/**
 * Writes `state` as JSON (2-space indent) to `statePath`: folders created, a new temp file beside it written with
 * STATE_FILE_MODE, then renamed into place. A failure removes the temp file it made, and nothing that was at its name
 * before (`wx` fails with EEXIST then), and leaves an existing file as it was. A folder it has to create is readable by
 * the owner only, so the names in it are not visible to others; a folder that is there keeps its mode.
 */
export async function writeStorageState(statePath: string, state: StorageState): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true, mode: STATE_FOLDER_MODE });
  // a name nobody can plant a link or a file at beforehand, and `wx` refuses one that is there all the same
  const partial = `${statePath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    // written by us with the final mode, not by Playwright at the process umask and tightened afterwards (F12)
    await writeFile(partial, JSON.stringify(state, null, 2), { mode: STATE_FILE_MODE, flag: 'wx' });
    await rename(partial, statePath);
  } catch (e) {
    // EEXIST: `wx` found something at the name and made nothing, so there is nothing of ours to remove
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await rm(partial, { force: true });
    throw e;
  }
}
