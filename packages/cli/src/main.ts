import { errorText } from './error-text';
import { processIo } from './io';
import { runCli } from './program';

/** A reader that went away, as `| head` does, is no fault: the command goes on and ends with its own exit code. */
function quietOnClosedPipe(stream: NodeJS.WriteStream): void {
  stream.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') throw e;
  });
}

/** Runs the CLI with the process's arguments and sets its exit code; an error that escapes is exit 2. */
export function main(): void {
  quietOnClosedPipe(process.stdout);
  quietOnClosedPipe(process.stderr);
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
