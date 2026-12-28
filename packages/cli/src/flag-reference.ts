import type { ConfigElsewhereMode, ConfigReportMode } from '@smokejumper/spec';

// The options of the commands that make a run (`run`, `crawl`, `baseline`) and the global ones, each with what a report may say
// of it. A report can be sent to somebody, and a flag holds a path, an address or a name: a flag with no row here is stored as
// nothing, and a test fails for an option with no row or a row with no option (design section 3, review finding 33).

export interface FlagRow {
  /** the long form of an option (`--base-url`), or `<name>` for an argument of the command (the address of `crawl`) */
  flag: string;
  /** what the report may keep of the value, as `CONFIG_REFERENCE` says it for a setting; `set`: only that the flag was given */
  report: ConfigReportMode;
  /** what a crawl of another site may store of the flag */
  elsewhere: ConfigElsewhereMode;
}

/**
 * One row per distinct option of `run`, `crawl` and `baseline` and per global option; a flag several of them share has one row.
 * `elsewhere` is `'same'` only for a flag that plainly changes how the page pass behaves and names nothing of the project; the
 * rest is `'none'`, so a new row leaks nothing until somebody decides it may. `--version` and `--help` end the command before a
 * run and have no row.
 */
export const FLAG_REFERENCE: readonly FlagRow[] = [
  { flag: '--config', report: 'set', elsewhere: 'none' },
  { flag: '--cwd', report: 'set', elsewhere: 'none' },
  { flag: '--quiet', report: 'value', elsewhere: 'same' },
  { flag: '--verbose', report: 'value', elsewhere: 'same' },
  { flag: '--spec', report: 'value', elsewhere: 'none' },
  { flag: '--tag', report: 'value', elsewhere: 'none' },
  { flag: '--exclude', report: 'value', elsewhere: 'none' },
  { flag: '--base-url', report: 'origin', elsewhere: 'none' },
  { flag: '--dev-server', report: 'value', elsewhere: 'same' },
  { flag: '--lighthouse', report: 'value', elsewhere: 'same' },
  { flag: '--json', report: 'value', elsewhere: 'same' },
  { flag: '--no-model', report: 'value', elsewhere: 'same' },
  { flag: '--no-judge', report: 'value', elsewhere: 'same' },
  { flag: '--changed', report: 'value', elsewhere: 'none' },
  { flag: '--base', report: 'value', elsewhere: 'none' },
  { flag: '--head', report: 'value', elsewhere: 'none' },
  { flag: '--allow-empty', report: 'value', elsewhere: 'none' },
  { flag: '--ci', report: 'value', elsewhere: 'none' },
  { flag: '--scope', report: 'value', elsewhere: 'none' },
  { flag: '--checks', report: 'value', elsewhere: 'none' },
  { flag: '--ai', report: 'value', elsewhere: 'none' },
  { flag: '--run-id', report: 'value', elsewhere: 'none' },
  { flag: '<url>', report: 'origin', elsewhere: 'same' },
  { flag: '--max-pages', report: 'value', elsewhere: 'same' },
  { flag: '--viewports', report: 'value', elsewhere: 'same' },
  { flag: '--project', report: 'value', elsewhere: 'none' },
  { flag: '--auth', report: 'value', elsewhere: 'none' },
  { flag: '--ignore-robots', report: 'value', elsewhere: 'same' },
  { flag: '--crawl', report: 'origin', elsewhere: 'none' },
  { flag: '--prune', report: 'value', elsewhere: 'none' },
];
