import { describe, expect, it } from 'vitest';
import { COMPARE_CONFIG_MAX, COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, COMPARE_RUNS_MAX, HISTORY_MAX, TRENDS_MAX } from '../src/index';

// The shapes of the comparison data are checked by `typecheck`; the limits are values that the CLI cuts to and the page relies on.
describe('the limits of the comparison data', () => {
  it('are the numbers the 0.4 plan names', () => {
    expect({ COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, COMPARE_CONFIG_MAX, COMPARE_RUNS_MAX, HISTORY_MAX, TRENDS_MAX }).toEqual({
      COMPARE_LIST_MAX: 20,
      COMPARE_MESSAGE_MAX: 200,
      COMPARE_CONFIG_MAX: 30,
      COMPARE_RUNS_MAX: 10,
      HISTORY_MAX: 20,
      TRENDS_MAX: 20,
    });
  });
});
