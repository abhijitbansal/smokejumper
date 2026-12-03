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
