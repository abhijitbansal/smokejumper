// Clears the browser driver's debug log before the driver is loaded (D276). Playwright reads DEBUG and DEBUG_FILE when it
// is imported, and with them set it logs every CDP message, cookies included. Imports nothing: it runs before the rest of
// the CLI loads.

/** Deletes `DEBUG` and `DEBUG_FILE` when any argument is `auth`. Clearing once too often only switches a debug log off. */
export function withoutProtocolLog(argv: readonly string[], env: Record<string, string | undefined>): void {
  if (!argv.includes('auth')) return;
  delete env.DEBUG;
  delete env.DEBUG_FILE;
}
