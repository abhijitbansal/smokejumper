import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { watchServer } from '../scripts/eval-servers.ts';

// real child processes, no timing margin: every wait is on the child's own exit event
const children: ChildProcess[] = [];
const node = (script: string): ChildProcess => {
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  children.push(child);
  return child;
};
const STAYS_UP = 'setInterval(() => {}, 1000)';

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

describe('watchServer', () => {
  it('rejects with the exit code when the server exits on its own', async () => {
    const child = node('process.exit(3)');
    await expect(watchServer(child, 'vite preview', () => false)).rejects.toThrow(/vite preview exited 3/);
  });

  it('rejects when the server had already exited before it was watched', async () => {
    const child = node('process.exit(0)');
    await once(child, 'exit');
    await expect(watchServer(child, 'fixture server', () => false)).rejects.toThrow(/fixture server exited 0/);
  });

  it('stays pending while the server runs, then rejects with the signal that killed it', async () => {
    const child = node(STAYS_UP);
    const watcher = watchServer(child, 'x', () => false);
    expect(await Promise.race([watcher, Promise.resolve('alive')])).toBe('alive');
    child.kill('SIGKILL');
    await expect(watcher).rejects.toThrow(/x was killed by SIGKILL/);
  });

  it('stays quiet when the server ends while the eval is stopping it', async () => {
    const child = node(STAYS_UP);
    const watcher = watchServer(child, 'x', () => true);
    child.kill('SIGKILL');
    await once(child, 'exit');
    expect(await Promise.race([watcher, Promise.resolve('quiet')])).toBe('quiet');
  });

  it('reads the stopping flag when the server exits, not when the watch starts', async () => {
    let stopping = false;
    const child = node(STAYS_UP);
    const watcher = watchServer(child, 'x', () => stopping);
    stopping = true;
    child.kill('SIGKILL');
    await once(child, 'exit');
    expect(await Promise.race([watcher, Promise.resolve('quiet')])).toBe('quiet');
  });
});
