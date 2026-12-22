import { describe, expect, it } from 'vitest';
import { siteValue } from '../src/commands/review-paths';

describe('a value of the site in a pack', () => {
  it('shows a text direction override, so that a reader sees the name the page really holds', () => {
    expect(siteValue('invoice\u202Efdp.exe')).toBe('`invoice\\u{202E}fdp.exe`');
  });

  it('stays on one line and inside its code span', () => {
    expect(siteValue('a\n# `heading`')).toBe("`a # 'heading'`");
  });
});
