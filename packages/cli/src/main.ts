import { errorText } from './error-text';
import { processIo } from './io';
import { runCli } from './program';

/** A reader that went away, as `| head` does, is no fault: the command goes on and ends with its own exit code. */
function quietOnClosedPipe(stream: NodeJS.WriteStream): void {
  stream.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') throw e;
  });
}

/** Node ends with 0 when nothing is left to do, also while the command still waits: that would be a pass without a result. */
function endedEarly(): void {
  process.stderr.write('error: smokejumper ended before its command did, so there is no result\n');
}

/** Runs the CLI with the process's arguments and sets its exit code; an error that escapes is exit 2. */
export function main(): void {
  quietOnClosedPipe(process.stdout);
  quietOnClosedPipe(process.stderr);
  process.exitCode = 2;
  process.once('beforeExit', endedEarly);
  runCli(process.argv.slice(2), processIo()).then(
    (code) => {
      process.off('beforeExit', endedEarly);
      process.exitCode = code;
    },
    (e: unknown) => {
      process.off('beforeExit', endedEarly);
      process.stderr.write(`error: ${errorText((e as Error).message)}\n`);
      process.exitCode = 2;
    },
  );
}
