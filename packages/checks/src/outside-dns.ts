// The DNS side of `outside-links` (D600). "This name does not exist" makes a finding, so it is said only when two
// askers agree: the system, which also reads the hosts file and the resolvers of a VPN, and DNS itself.
import { lookup, Resolver } from 'node:dns/promises';

export interface Network {
  /** Every address of a name. Rejects with code `ENOTFOUND` only when DNS says that the name does not exist. */
  resolve(name: string): Promise<string[]>;
  /** Which addresses may be connected to; the default is `isPublicAddress`. Tests alone pass their own. */
  allowed?: (ip: string) => boolean;
}

export interface ResolveDeps {
  lookup(name: string): Promise<string[]>;
  resolve4(name: string): Promise<unknown>;
  resolve6(name: string): Promise<unknown>;
  env: Readonly<Record<string, string | undefined>>;
}

const PROXY_VARIABLES = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']);

/** Behind a proxy the machine need not know the names of the public internet: the proxy asks for them. */
const behindProxy = (env: ResolveDeps['env']): boolean =>
  Object.entries(env).some(([name, value]) => value !== undefined && value !== '' && PROXY_VARIABLES.has(name.toUpperCase()));

function machine(): ResolveDeps {
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  return {
    lookup: async (name) => (await lookup(name, { all: true })).map((found) => found.address),
    resolve4: (name) => resolver.resolve4(name),
    resolve6: (name) => resolver.resolve6(name),
    env: process.env,
  };
}

/** Whether DNS answers "no such name" to both questions; a failure to answer, and a name with no record, are not that. */
async function dnsSaysNo(name: string, deps: ResolveDeps): Promise<boolean> {
  const answers = await Promise.allSettled([deps.resolve4(name), deps.resolve6(name)]);
  return answers.every((answer) => answer.status === 'rejected' && (answer.reason as NodeJS.ErrnoException).code === 'ENOTFOUND');
}

export async function systemResolve(name: string, deps: ResolveDeps = machine()): Promise<string[]> {
  try {
    return await deps.lookup(name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOTFOUND') throw e;
    if (!behindProxy(deps.env) && (await dnsSaysNo(name, deps))) throw e;
    throw Object.assign(new Error(`DNS gave no answer about ${name}`), { code: 'ENOANSWER' });
  }
}
