import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { extractJson, summarizeIssues } from '../src/index';

describe('extractJson', () => {
  it('parses a bare object or array', () => {
    expect(extractJson('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('  [1, 2]\n')).toEqual({ ok: true, value: [1, 2] });
  });

  it('takes the value out of a ```json fence', () => {
    expect(extractJson('```json\n{"actions": []}\n```')).toEqual({ ok: true, value: { actions: [] } });
    expect(extractJson('Here it is:\n```JSON\n{"a": 1}\n```\nDone.')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('```\n[{"a": 1}]\n```')).toEqual({ ok: true, value: [{ a: 1 }] });
    expect(extractJson('```json {"a": 1}```')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('tolerates prose around one object', () => {
    expect(extractJson('Sure! The answer is {"verdict": "pass"}. Hope that helps.')).toEqual({
      ok: true,
      value: { verdict: 'pass' },
    });
  });

  it('skips brace-y prose that is not JSON and picks the value that parses', () => {
    expect(extractJson('I used the {label} locator: {"kind": "click"}')).toEqual({ ok: true, value: { kind: 'click' } });
  });

  it('ignores braces and brackets inside JSON strings', () => {
    expect(extractJson('{"text": "a } b ] {", "n": [1, {"m": "}\\""}]}')).toEqual({
      ok: true,
      value: { text: 'a } b ] {', n: [1, { m: '}"' }] },
    });
  });

  it('prefers a fenced block over JSON-looking prose outside it', () => {
    expect(extractJson('See note [1].\n```json\n{"a": 1}\n```')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('falls back to the whole text when the fences hold no JSON', () => {
    expect(extractJson('```\nnot json\n```\n{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
    // a fence labelled with another language is not trusted as JSON, but its content still counts
    expect(extractJson('```js\n{"a": 1}\n```')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('fails on two top-level values', () => {
    expect(extractJson('{"a": 1} {"b": 2}')).toEqual({ ok: false, error: 'found 2 JSON values; expected exactly one object or array' });
    expect(extractJson('[1]\n{"a": 1}').ok).toBe(false);
    expect(extractJson('```json\n{"a":1}\n```\nor\n```json\n{"b":2}\n```').ok).toBe(false);
  });

  it('fails when there is no JSON object or array', () => {
    const none = { ok: false, error: 'no JSON object or array found in the reply' };
    expect(extractJson('I cannot help with that.')).toEqual(none);
    expect(extractJson('')).toEqual(none);
    expect(extractJson('"just a string"')).toEqual(none);
    expect(extractJson('{"actions": [{"kind": "click"')).toEqual(none); // truncated reply
  });

  it('reports the JSON syntax error for a balanced but invalid object', () => {
    const r = extractJson('{"a": 1,}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^invalid JSON: \S/);
  });

  it('does not dig a valid inner value out of an invalid outer one', () => {
    const r = extractJson('{"actions": [{"kind": "click"}],}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^invalid JSON/);
  });

  it('refuses a reply too long to scan', () => {
    const r = extractJson(`{"a": "${'x'.repeat(200_001)}"}`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('too long');
  });
});

describe('summarizeIssues', () => {
  it('joins path and message per issue, names the root, and caps the list', () => {
    const schema = z.object({ a: z.string(), b: z.array(z.number()) });
    const r = schema.safeParse({ a: 1, b: ['x'] });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(summarizeIssues(r.error.issues)).toBe('a: Invalid input: expected string, received number; b.0: Invalid input: expected number, received string');
    expect(summarizeIssues([{ path: [], message: 'Expected object' }])).toBe('(root): Expected object');
    const many = Array.from({ length: 7 }, (_, i) => ({ path: ['k', i], message: 'bad' }));
    expect(summarizeIssues(many)).toBe('k.0: bad; k.1: bad; k.2: bad; k.3: bad; k.4: bad; and 2 more');
  });
});
