// What ends an `auth` command from outside: Ctrl-C, a command's time limit (an agent's sends SIGTERM) and a closed
// terminal. Playwright's own handlers of SIGTERM and SIGHUP only close the browsers and leave the process running (the
// auth check browser is launched without them), so the command has to see the signal itself.
export const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export interface Interrupt {
  /** Aborted by the first signal; that signal is then no longer listened for, so a second one ends the process as usual. */
  signal: AbortSignal;
  /** Stops listening. Call it once the command is over. */
  release: () => void;
}

export function listenForInterrupt(): Interrupt {
  const controller = new AbortController();
  const release = (): void => INTERRUPTS.forEach((name) => process.removeListener(name, onSignal));
  const onSignal = (): void => {
    release();
    controller.abort();
  };
  INTERRUPTS.forEach((name) => process.on(name, onSignal));
  return { signal: controller.signal, release };
}
