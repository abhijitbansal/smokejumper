import { describe, expect, it } from 'vitest';
import { PERF_RULES, SECURITY_RULES, CHECK_ID_LIST } from '@smokejumper/spec';
import { titleOf, whatToDo } from '@smokejumper/report';

// cli may import spec and report together: the rules the page explains are the rules the checks can write
const SOURCES = [...CHECK_ID_LIST, 'flow', 'page'] as const;

describe('the report explains every source and every rule', () => {
  it.each(SOURCES)('the source %s has a title and a what-to-do sentence', (source) => {
    expect(titleOf(source).length).toBeGreaterThan(3);
    expect(whatToDo(source).length).toBeGreaterThan(20);
  });

  it.each([
    ...PERF_RULES.map((id) => ['perf', id] as const),
    ...SECURITY_RULES.map((id) => ['security', id] as const),
    ...(['unreachable', 'redirected-offsite', 'redirected-to-login', 'redirected-elsewhere'] as const).map((k) => ['page', k] as const),
  ])('the rule %s %s has its own title and what-to-do sentence', (source, rule) => {
    expect(whatToDo(source, rule)).not.toBe(whatToDo(source));
    expect(titleOf(source, rule)).not.toBe(titleOf(source));
  });

  it('the vitals source, which no check lists, has a title and a sentence', () => {
    expect(titleOf('vitals').length).toBeGreaterThan(3);
    expect(whatToDo('vitals').length).toBeGreaterThan(20);
  });
});
