import { applyEnvHeaders, type ResolvedConfig } from '@smokejumper/spec';

const HEADERS_ENV = 'SMOKEJUMPER_HEADERS';

/**
 * The values of a `SMOKEJUMPER_HEADERS` that `applyEnvHeaders` could not read: for each line that is not empty, the trimmed text
 * after its first `:`, or the whole trimmed line when it has none. A secret that is badly written is still a secret.
 */
function looseHeaderValues(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const colon = line.indexOf(':');
      return (colon === -1 ? line : line.slice(colon + 1)).trim();
    });
}

/**
 * Every value that no log line may hold: the values of `config.http.headers` and of the headers the environment adds (a config
 * value they replace is still a secret), the password of `http.credentials`, and the value of the environment variable that
 * names the model key. Empty values are left out. It never throws: a malformed `SMOKEJUMPER_HEADERS` is a `ConfigError` for
 * the commands that read it, and no other command may get a new exit code from the log.
 */
export function knownSecrets(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): string[] {
  const values: Array<string | undefined> = [...Object.values(config.http.headers ?? {}), config.http.credentials?.password];
  const key = env[config.model.apiKeyEnv];
  values.push(key);
  const raw = env[HEADERS_ENV];
  if (raw !== undefined && raw.trim() !== '') {
    try {
      values.push(...Object.values(applyEnvHeaders(config, env).http.headers ?? {}));
    } catch {
      values.push(...looseHeaderValues(raw));
    }
  }
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))];
}
