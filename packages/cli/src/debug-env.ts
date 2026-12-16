// Clears the browser driver's debug switches before the driver is loaded (D276). Playwright reads DEBUG and DEBUG_FILE when
// it is imported, and with them set it logs every CDP message, cookies included; with PWDEBUG it opens its inspector on the
// context, or puts its console API into pages. Imports nothing: it runs before the rest of the CLI loads.

/** The variables that switch the driver's debugging on. */
export const DEBUG_VARIABLES = ['DEBUG', 'DEBUG_FILE', 'PWDEBUG'] as const;

/** Deletes DEBUG_VARIABLES when any argument is `auth`. Clearing once too often only switches a debug log off. */
export function withoutProtocolLog(argv: readonly string[], env: Record<string, string | undefined>): void {
  if (!argv.includes('auth')) return;
  for (const name of DEBUG_VARIABLES) delete env[name];
}
