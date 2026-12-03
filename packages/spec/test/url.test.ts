import { describe, expect, it } from 'vitest';
import { resolveSpecUrl } from '../src/index';

describe('resolveSpecUrl (a spec url is relative to the path of baseURL)', () => {
  it.each([
    ['http://host', '/checkout', 'http://host/checkout'],
    ['http://host/', '/checkout', 'http://host/checkout'],
    ['http://host/app', '/checkout', 'http://host/app/checkout'],
    ['http://host/app/', '/checkout?cart=3#x', 'http://host/app/checkout?cart=3#x'],
    ['http://host:3100/a/b', '/', 'http://host:3100/a/b/'],
    ['http://host/app', '/products/42?x=1', 'http://host/app/products/42?x=1'],
  ])('%s + %s gives %s', (base, rel, expected) => {
    expect(resolveSpecUrl(base, rel)).toBe(expected);
  });

  it('keeps the base origin whatever the url looks like', () => {
    expect(new URL(resolveSpecUrl('http://host/app', '//evil.example/x')).origin).toBe('http://host');
    expect(new URL(resolveSpecUrl('http://host', '//evil.example/x')).origin).toBe('http://host');
  });

  it('passes an absolute URL through unchanged', () => {
    expect(resolveSpecUrl('http://host/app', 'http://other.test/x')).toBe('http://other.test/x');
  });
});
