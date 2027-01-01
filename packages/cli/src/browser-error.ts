// What is said when Chromium does not start (0.10.0).
import { firstLine } from './first-line';

/** The version of the `playwright` dependency: `install-deps` of another one may install other packages. A test keeps the two equal. */
const PLAYWRIGHT_VERSION = '1.64.1';

/** Chromium is there and its libraries are not, as in a slim container: installing the browser again does not help. */
export const MISSING_LIBRARIES = `the system libraries of Chromium are missing. Install them as root with: npx playwright@${PLAYWRIGHT_VERSION} install-deps chromium (on Debian or Ubuntu)`;

/** What follows `could not start the browser: `, from the error that Playwright threw. */
export function launchFault(message: string): string {
  // Playwright looks for the libraries itself on the systems it knows. On another one the loader of Linux says what it did not find,
  // far below a first line that speaks of a closed browser.
  if (/Host system is missing dependencies|error while loading shared libraries/.test(message)) return MISSING_LIBRARIES;
  const first = firstLine(message);
  return /Executable doesn't exist/.test(first) ? `${first}. Install it with: npx playwright install chromium` : first;
}
