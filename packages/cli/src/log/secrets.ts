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

/** The text of `value` percent-encoded as a URL component, or null when it cannot be (a lone surrogate) or does not change. */
function encodedForm(value: string): string | null {
  try {
    const encoded = encodeURIComponent(value);
    return encoded === value ? null : encoded;
  } catch {
    return null;
  }
}

/**
 * Each value of `values` and the other ways it shows up in a text: the part after its first word (the token of `Bearer x`, `Basic x`
 * or `token x`, which a branch name, a flag or a file name may hold alone) and the `encodeURIComponent` form of each (a password
 * in an address). The consumers drop what is shorter than `MIN_SECRET_LENGTH`, so a scheme word and a short token stay as they are.
 */
export function secretForms(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    const afterScheme = /^\S+\s+(\S.*)$/s.exec(value.trim())?.[1];
    for (const form of afterScheme === undefined ? [value] : [value, afterScheme]) {
      forms.add(form);
      const encoded = encodedForm(form);
      if (encoded !== null) forms.add(encoded);
    }
  }
  return [...forms];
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
