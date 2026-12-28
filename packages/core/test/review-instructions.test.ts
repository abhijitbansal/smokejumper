import { describe, expect, it } from 'vitest';
import { parseSpec } from '@smokejumper/spec';
import { numberedInstructions } from '../src/index';

const spec = (name: string, route: string, review: string) => parseSpec(`---\nroute: ${route}\npurpose: p\nreview: ${review}\n---\n`, `/r/specs/${name}.md`, '/r').spec;

describe('numberedInstructions', () => {
  it('numbers the config instructions c1.. and those of the specs s1.., each with its page', () => {
    expect(numberedInstructions(['Show the currency', 'Formal address'], [spec('cart', '/cart', '[One total, Ein Preis mit €]'), spec('home', '/', 'No jargon')])).toEqual([
      { id: 'c1', text: 'Show the currency' },
      { id: 'c2', text: 'Formal address' },
      { id: 's1', text: 'One total', route: '/cart', specId: 'cart' },
      { id: 's2', text: 'Ein Preis mit €', route: '/cart', specId: 'cart' },
      { id: 's3', text: 'No jargon', route: '/', specId: 'home' },
    ]);
  });

  it('gives nothing when neither has one', () => {
    expect(numberedInstructions([])).toEqual([]);
    expect(numberedInstructions([], [parseSpec('---\nroute: /\npurpose: p\n---\n', '/r/specs/a.md', '/r').spec])).toEqual([]);
  });

  it('masks a secret written into an instruction', () => {
    const [only] = numberedInstructions(['The page /reset?token=zq81KfLm20PxAa9 must say what it does']);
    expect(only?.text).not.toContain('zq81KfLm20PxAa9');
    expect(only?.text).toContain('must say what it does');
  });
});
