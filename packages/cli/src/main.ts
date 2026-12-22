import { errorText } from './error-text';
import { processIo } from './io';
import { runCli } from './program';

/** Runs the CLI with the process's arguments and sets its exit code; an error that escapes is exit 2. */
export function main(): void {
  runCli(process.argv.slice(2), processIo()).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`error: ${errorText((e as Error).message)}\n`);
      process.exitCode = 2;
    },
  );
}
