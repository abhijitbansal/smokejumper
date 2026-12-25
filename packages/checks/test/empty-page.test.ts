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
    ['{"id":7,"name":"Ann","roles":[]}', false],
    ['{"user":{"name":"Ann"},"errors":[]}', false],
    ['{"items":[],"page":1,"next":null,"query":""}', true],
    ['{"status":"ok","success":true,"data":[]}', true],
    ['null', false],
    ['[', false],
  ])('%s: %s', (text, empty) => {
    expect(isEmptyList(text)).toBe(empty);
  });
});
