// What is said when Chromium does not start (0.10.0). The texts are those of playwright-core 1.64.1 (`validateDependenciesLinux` in
// lib/coreBundle.js) and of the loader of Linux: a runner that lacks the libraries was told to install a browser that it had.
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { launchFault } from '../src/browser-error';

const LIBRARIES = 'the system libraries of Chromium are missing. Install them as root with: npx playwright@1.64.1 install-deps chromium (on Debian or Ubuntu)';

const box = (...lines: string[]): string => ['╔══════════════════════════════════════════════════════╗', ...lines.map((line) => `║ ${line.padEnd(52)} ║`), '╚══════════════════════════════════════════════════════╝'].join('\n');

describe('launchFault', () => {
  it.each([
    [
      'the packages that Playwright knows are missing',
      `browserType.launch: \n${box('Host system is missing dependencies to run browsers.', 'Please install them with the following command:', '', '    sudo npx playwright install-deps', '', 'Alternatively, use apt:', '    sudo apt-get install libnss3\\', '        libnspr4', '', '<3 Playwright Team')}`,
    ],
    ['the libraries are of no package that it knows', `browserType.launch: \n${box('Host system is missing dependencies to run browsers.', 'Missing libraries:', '    libnss3.so')}`],
    [
      'it does not know the system, and Chromium ends at once',
      'browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n\n<launched> pid=42\n[pid=42][err] /root/.cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell: error while loading shared libraries: libnss3.so: cannot open shared object file: No such file or directory',
    ],
  ])('names install-deps and not the browser when %s', (_what, message) => {
    expect(launchFault(message)).toBe(LIBRARIES);
  });

  it('names the version of the Playwright that the CLI depends on, as docs/cli.md does', async () => {
    const { dependencies } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: { playwright: string } };

    expect(launchFault('error while loading shared libraries: libnss3.so')).toContain(`npx playwright@${dependencies.playwright} install-deps chromium`);
    expect(await readFile(new URL('../../../docs/cli.md', import.meta.url), 'utf8')).toContain(`npx playwright@${dependencies.playwright} install-deps chromium`);
  });

  it('says how to install a browser that is not there', () => {
    const message = `browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chrome-headless-shell\n${box('Looks like Playwright was just installed or updated.', '    npx playwright install')}`;

    expect(launchFault(message)).toBe("browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chrome-headless-shell. Install it with: npx playwright install chromium");
  });

  it.each([
    ['its first line, and no cure that would not help', 'browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n\n[err] No usable sandbox!', 'browserType.launch: Target page, context or browser has been closed'],
    ['a word for an error without a text', '', 'unknown error'],
  ])('keeps of any other error %s', (_what, message, said) => {
    expect(launchFault(message)).toBe(said);
  });
});
