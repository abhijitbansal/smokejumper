// The config file is a file of the repository, which holds what it likes: a pipe is not waited on, and only a regular file of
// a size that a config has is read. A link to one is followed.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { ConfigError } from './errors';
import { readAtMost } from './spec-file';

export const MAX_CONFIG_FILE_BYTES = 256 * 1024;
const TOO_LARGE = 'it is larger than 256 KB';

async function read(file: string, refuse: (why: string) => never): Promise<string> {
  // O_NONBLOCK: opening a pipe for reading would else wait for a writer
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (info.isDirectory()) return refuse('it is a folder');
    if (!info.isFile()) return refuse('it is not a regular file');
    // one byte over the limit is enough to know that the file is over it, also when it grows while it is read
    const bytes = await readAtMost(handle, MAX_CONFIG_FILE_BYTES + 1);
    return bytes.length > MAX_CONFIG_FILE_BYTES ? refuse(TOO_LARGE) : bytes.toString('utf8');
  } finally {
    await handle.close();
  }
}

/** The text of the config `file`. @throws ConfigError that names the file and why it was not read. */
export async function readConfigFile(file: string): Promise<string> {
  const refuse = (why: string): never => {
    throw new ConfigError(`could not load ${file}: ${why}`);
  };
  try {
    return await read(file, refuse);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return refuse((e as NodeJS.ErrnoException).code ?? 'it cannot be read');
  }
}
