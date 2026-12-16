// How the browser of the check before saving is launched. No browser starts here: a second one would break the one-browser
// rule (P20 records that the default launch is not exercised end to end). What is measured instead, by hand, is in D293.
import { chromium } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchCheckBrowser } from '../src/auth/window';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('launchCheckBrowser', () => {
  it("leaves SIGINT, SIGTERM and SIGHUP to the command: Playwright's handlers of the last two only close the browser", async () => {
    const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('no browser in a unit test'));

    await expect(launchCheckBrowser()).rejects.toThrow('no browser in a unit test');

    expect(launch).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]![0]).toStrictEqual({
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  });
});
