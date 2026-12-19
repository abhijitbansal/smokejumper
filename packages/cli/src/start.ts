import { firstLine } from './first-line';

/**
 * Loads the CLI and starts it. A load that rejects (a missing chunk or dependency of a broken install) and a `main`
 * that throws while it starts are exit 2, with one error line: left alone, Node would print the stack and exit 1,
 * the code that means "gating findings". `main` sets the exit code of a run itself, later, so 0 here only means it
 * started.
 */
export async function startCli(load: () => Promise<{ main(): void }>, io: { err(text: string): void }): Promise<number> {
  try {
    const loaded = await load();
    loaded.main();
  } catch (e) {
    io.err(`error: ${firstLine(e instanceof Error ? e.message : String(e))}\n`);
    return 2;
  }
  return 0;
}
