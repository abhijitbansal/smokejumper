import { describe, expect, it } from 'vitest';
import { isEmptyList } from '../src/empty-page';

describe('isEmptyList', () => {
  it.each([
    ['[]', true],
    ['{"items":[],"total":0}', true],
    ['{"data":{"products":{"edges":[]}}}', true],
    ['{"items":[],"facets":[]}', true],
    ['[{"id":1}]', false],
    ['{"items":[],"facets":["red"]}', false],
    ['{"currency":"EUR"}', false],
    ['null', false],
    ['[', false],
  ])('%s: %s', (text, empty) => {
    expect(isEmptyList(text)).toBe(empty);
  });
});
