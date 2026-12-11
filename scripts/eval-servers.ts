import type { ChildProcess } from 'node:child_process';

function endMessage(name: string, code: number | null, signal: NodeJS.Signals | null): string {
  return signal === null ? `${name} exited ${code}` : `${name} was killed by ${signal}`;
}

/**
 * Rejects when a server the eval started ends (`<name> exited <code>` or `<name> was killed by <signal>`) and never
 * resolves. A server that dies mid-run would otherwise leave its pages unreachable and the crawl would score them as
 * false positives; racing a target against this turns that into an eval error. An end while `isStopping()` is true is
 * the eval's own shutdown and is ignored; the flag is read when the server ends, not when the watch starts.
 */
export function watchServer(child: ChildProcess, name: string, isStopping: () => boolean): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    // an 'exit' that fired before the watch started never fires again
    if (child.exitCode !== null || child.signalCode !== null) {
      if (!isStopping()) reject(new Error(endMessage(name, child.exitCode, child.signalCode)));
      return;
    }
    child.once('exit', (code, signal) => {
      if (!isStopping()) reject(new Error(endMessage(name, code, signal)));
    });
  });
}
