#!/usr/bin/env node
import { nodeVersionProblem } from './node-version';
import { startCli } from './start';

// Checked before the rest of the CLI loads (main is a dynamic import): an older Node would fail later, when it
// meets a TypeScript config, with an error that does not say the Node is the cause.
const problem = nodeVersionProblem(process.versions.node);
if (problem !== null) {
  process.stderr.write(`error: ${problem}\n`);
  process.exitCode = 2;
} else {
  const code = await startCli(() => import('./main'), { err: (text) => void process.stderr.write(text) });
  // main sets the exit code of the run itself, later: only a failed start is set here
  if (code !== 0) process.exitCode = code;
}
