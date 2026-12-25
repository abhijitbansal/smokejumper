import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A command of the CLI writes a run log (D344). A test that spawns the built CLI passes `process.env` on, so this keeps every
// such log out of the real home folder. A test that reads a log gives its own command a folder of its own: this one is
// written and pruned by every test worker at once. An empty value counts as unset: the CLI reads it as "use the home folder".
if (!process.env.SMOKEJUMPER_LOG_DIR) process.env.SMOKEJUMPER_LOG_DIR = join(tmpdir(), 'smokejumper-test-logs');

// The same hand-over of `process.env` would carry a `SMOKEJUMPER_RUN_ID_HOST` of the developer's shell (D374) into every spawned CLI and
// take the user's name out of the run ids that the tests expect. A test that wants it sets it in its own `env`.
delete process.env.SMOKEJUMPER_RUN_ID_HOST;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const realFetch = globalThis.fetch;

function hostOf(input: Parameters<typeof fetch>[0]): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(raw).hostname;
}

globalThis.fetch = (async (input, init) => {
  const host = hostOf(input);
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`network access blocked in tests: ${host}`);
  }
  return realFetch(input, init);
}) as typeof fetch;

// A commit starts `git maintenance run --auto --detach`, which repacks the repository while the test goes on: the next git command
// then failed now and then with "could not parse HEAD" (D524). A test that gives git a config of its own this way replaces it.
if (process.env.GIT_CONFIG_COUNT === undefined) {
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'maintenance.auto';
  process.env.GIT_CONFIG_VALUE_0 = 'false';
}
