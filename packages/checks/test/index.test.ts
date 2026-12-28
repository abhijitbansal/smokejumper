import { describe, expect, it } from 'vitest';
import { defaultChecks } from '../src/index';

describe('defaultChecks', () => {
  it('contains every check, with listener set for the three request and console checks', () => {
    expect(defaultChecks.map((c) => c.id).sort()).toEqual(
      ['a11y', 'broken-links', 'console', 'content', 'duplicate-requests', 'failed-requests', 'keyboard', 'layout', 'outside-links', 'overflow', 'page-basics', 'perf', 'security', 'vitals'],
    );
    expect(defaultChecks.filter((c) => c.listener).map((c) => c.id).sort()).toEqual([
      'console',
      'duplicate-requests',
      'failed-requests',
    ]);
  });
});
