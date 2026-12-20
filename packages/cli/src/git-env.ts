// How smokejumper starts git in a folder that may be somebody else's repository (D295 F4, D346). A repository's config
// can name commands, and a git hook (or a parent git) sets variables that point git at another repository.
import { devNull } from 'node:os';

/**
 * The variables of the caller that change which repository git reads, or what it finds in it. Every `GIT_CONFIG*` goes
 * too (`GIT_CONFIG_COUNT` with its keys and values, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`):
 * each can set `core.fsmonitor` or `core.excludesFile` for this run. Case is ignored, as a Windows environment does. A person
 * whose only ignore rule is in a global config named by `GIT_CONFIG_GLOBAL` is warned about a file that is in fact ignored:
 * a warning, never a refusal (F4, third security review of auth).
 */
const VARIABLES_OF_THE_CALLER =
  /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_COMMON_DIR|GIT_NAMESPACE|GIT_PREFIX|GIT_CONFIG.*)$/i;

/**
 * `env` without the caller's GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES,
 * GIT_COMMON_DIR, GIT_NAMESPACE, GIT_PREFIX and every GIT_CONFIG*; with GIT_TERMINAL_PROMPT=0, GIT_OPTIONAL_LOCKS=0 and
 * GIT_NO_LAZY_FETCH=1. GIT_CEILING_DIRECTORIES is kept: it can only make git find less.
 */
export function gitEnvFor(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const kept = Object.entries(env).filter(([name]) => !VARIABLES_OF_THE_CALLER.test(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
}

/** Every transport git ships. A repository's own `protocol.<name>.allow` is more specific than `protocol.allow`, so each is named. */
export const GIT_PROTOCOLS = ['file', 'ext', 'ssh', 'git', 'http', 'https'] as const;

/**
 * Before the git subcommand: no command from the repository's config (the file system monitor, a hook), no index write,
 * no pager, no transport. `GIT_NO_LAZY_FETCH` exists only from git 2.45.1, and an older git ignores it: in a partial clone
 * `status` could then fetch a missing object and start what the config names for the transport (`remote.<name>.uploadpack`,
 * `core.sshCommand`, the `ext::` transport, a credential helper). `protocol.allow=never` refuses every transport on any git
 * from 2.12, and a `-c` value wins over the repository's value of the same key.
 */
export const GIT_GUARDS: readonly string[] = [
  '--no-pager',
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${devNull}`,
  '-c',
  'protocol.allow=never',
  ...GIT_PROTOCOLS.flatMap((protocol) => ['-c', `protocol.${protocol}.allow=never`]),
];
