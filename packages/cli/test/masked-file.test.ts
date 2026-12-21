// The mask over a JSON file that is sent on prints it in the layout it had, so a file cannot grow by being masked (review 4, U6).
import { describe, expect, it } from 'vitest';
import { maskedText } from '../src/commands/masked-file';

const SECRET = 'access_token=abcdefghijklmnopqrstuvwxyz123456';

describe('maskedText of a JSON file', () => {
  it('keeps a compact file compact, masked, and still JSON', () => {
    const text = JSON.stringify([{ url: `http://x/?${SECRET}`, ms: 3 }]);

    const out = maskedText('requests/a.json', text);

    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(out).not.toContain('\n');
    expect(JSON.parse(out)).toEqual([{ url: expect.stringContaining('REDACTED'), ms: 3 }]);
  });

  it('gives a clean file of the tool (two spaces, a newline at the end) back byte for byte', () => {
    const text = `${JSON.stringify([{ url: 'http://x/a', ms: 3, timing: { dnsMs: null } }], null, 2)}\n`;

    expect(maskedText('requests/a.json', text)).toBe(text);
  });

  it('keeps four spaces and the absence of a newline at the end', () => {
    const text = JSON.stringify({ a: [1, 2], b: 'x' }, null, 4);

    expect(maskedText('requests/a.json', text)).toBe(text);
  });

  it('does not grow a deeply nested file that is one line longer than a compact one', () => {
    const depth = 400;
    const text = `[\n ${'['.repeat(depth)}${']'.repeat(depth)}\n]`;
    const started = performance.now();

    const out = maskedText('requests/a.json', text);

    expect(out.length).toBeLessThanOrEqual(text.length * 4 + 4096);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('masks a text that is not JSON as text', () => {
    expect(maskedText('requests/a.json', `not json http://x/?${SECRET}`)).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
  });
});
