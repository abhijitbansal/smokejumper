import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as index from '../src/index';
import { refreshSpecMarkdown, refreshSpecsYaml, REFRESH_KEYS, specFingerprint, SpecError, SpecRefreshError, type SpecFrontmatter } from '../src/index';
import { entry, HOSTILE, md, MD, MD_FILE } from './refresh-helpers';

describe('refreshSpecMarkdown', () => {
  it('rewrites the frontmatter, keeps its comments and keeps the body byte for byte', () => {
    const body = MD.slice(MD.indexOf('\n---\n', 4) + 1);
    const next = refreshSpecMarkdown(MD, { invariants: ['The grid shows products', 'The header shows the cart'], summary: 'S' }, MD_FILE);
    expect(next).toBe(
      [
        '---',
        'route: /',
        'purpose: Home # landing',
        'summary: S',
        '# between',
        '# goes up',
        'invariants:',
        '  - The grid shows products # keep me',
        '  - The header shows the cart',
        'status: draft',
        body,
      ].join('\n'),
    );
    expect(md(next).body).toBe(md(MD).body);
  });

  it('keeps CRLF line ends and a BOM', () => {
    const crlf = `\uFEFF${MD.replace(/\n/g, '\r\n')}`;
    const next = refreshSpecMarkdown(crlf, { summary: 'S' }, MD_FILE);
    expect(next.startsWith('\uFEFF---\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(next.slice(next.indexOf('\r\n---\r\n', 6))).toBe(crlf.slice(crlf.indexOf('\r\n---\r\n', 6)));
    expect(md(next).frontmatter.summary).toBe('S');
  });

  it('takes the line ending of the first line and keeps the bytes after the closing line, whatever they are', () => {
    const mixed = MD.replace('\n\n# Home\n\nSome text.\n', '\r\n\r\n# Home\r\n\r\nSome text.\r\n');
    const next = refreshSpecMarkdown(mixed, { summary: 'S' }, MD_FILE);
    expect(next.startsWith('---\npurpose')).toBe(false);
    expect(next.startsWith('---\nroute: /\n')).toBe(true);
    expect(next.slice(next.indexOf('\n---\r\n'))).toBe(mixed.slice(mixed.indexOf('\n---\r\n')));
  });

  it('writes indentation as 2 spaces and a one-line list as [ a, b ] in the frontmatter', () => {
    const text = '---\nroute: /\npurpose: Home\ntags: [a, b]\nflows:\n    - id: x\n      steps:\n          - go\nstatus: draft\n---\nbody\n';
    expect(refreshSpecMarkdown(text, { summary: 'S' }, MD_FILE)).toBe(
      '---\nroute: /\npurpose: Home\nsummary: S\ntags: [ a, b ]\nflows:\n  - id: x\n    steps:\n      - go\nstatus: draft\n---\nbody\n',
    );
  });

  it('an empty list removes the key and a new key takes its place in the order', () => {
    const next = refreshSpecMarkdown(MD, { invariants: [], reviewed: { at: '2026-12-19', model: 'm' } }, MD_FILE);
    const fm = md(next).frontmatter;
    expect(fm.invariants).toEqual([]);
    expect(fm.reviewed).toEqual({ at: '2026-12-19', model: 'm' });
    expect(next.split('\n').slice(0, 11)).toEqual([
      '---',
      'route: /',
      'purpose: Home # landing',
      '# keep me',
      '# between',
      '# goes up',
      'status: draft',
      'reviewed:',
      '  at: 2026-12-19',
      '  model: m',
      '---',
    ]);
  });

  it.each(HOSTILE)('a hostile new key value stays a value, status stays draft and the body is unchanged (%j)', (value) => {
    const next = refreshSpecMarkdown(MD, { summary: value }, MD_FILE);
    const spec = md(next);
    expect(spec.frontmatter.summary).toBe(value);
    expect(spec.frontmatter.status).toBe('draft');
    expect(spec.body).toBe(md(MD).body);
  });

  it.each(HOSTILE)('a hostile value written into an existing text value and into a list item stays a value, and the comments stay (%j)', (value) => {
    const next = refreshSpecMarkdown(MD, { purpose: value, invariants: [value] }, MD_FILE);
    const spec = md(next);
    expect(spec.frontmatter.purpose).toBe(value);
    expect(spec.frontmatter.invariants).toEqual([value]);
    expect(spec.frontmatter.status).toBe('draft');
    expect(spec.body).toBe(md(MD).body);
    expect(next).toContain('# landing');
    expect(next).toContain('# keep me');
  });

  it('a patch with a key outside the refresh set throws', () => {
    expect(() => refreshSpecMarkdown(MD, { status: 'approved' } as never, MD_FILE)).toThrow(/status/);
    expect(() => refreshSpecMarkdown(MD, { route: '/x' } as never, MD_FILE)).toThrow(SpecRefreshError);
  });

  it('a file with no frontmatter throws a SpecError that names the file', () => {
    expect(() => refreshSpecMarkdown('# no frontmatter\n', { summary: 'S' }, MD_FILE)).toThrow(SpecError);
    expect(() => refreshSpecMarkdown('---\nroute: /\n', { summary: 'S' }, MD_FILE)).toThrow(/not closed/);
  });

  it('applying a patch twice gives the text of once', () => {
    const patch = { summary: 'S', tags: ['a'], flows: [{ id: 'x', steps: ['go'] }] };
    const once = refreshSpecMarkdown(MD, patch, MD_FILE);
    expect(refreshSpecMarkdown(once, patch, MD_FILE)).toBe(once);
  });
});

describe('the refresh exports of the package', () => {
  it('are the public ones; the guard seams stay package internal', () => {
    const refreshNames = Object.keys(index).filter((name) => /refresh|fingerprint/i.test(name));
    expect(refreshNames.sort()).toEqual(['REFRESH_KEYS', 'SpecRefreshError', 'refreshSpecMarkdown', 'refreshSpecsYaml', 'specFingerprint']);
  });
});

describe('REFRESH_KEYS', () => {
  it('is the seven keys a refresh may set', () => {
    expect([...REFRESH_KEYS]).toEqual(['purpose', 'summary', 'flows', 'invariants', 'criticality', 'tags', 'reviewed']);
  });
});

describe('specFingerprint', () => {
  const base: Pick<{ frontmatter: SpecFrontmatter; body: string }, 'frontmatter' | 'body'> = {
    frontmatter: { route: '/', purpose: 'P', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' },
    body: '',
  };

  it('is the sha256 of the canonical JSON with sorted keys', () => {
    const canonical =
      '{"body":"","frontmatter":{"checks":{},"flows":[],"invariants":[],"purpose":"P","route":"/","sources":[],"status":"draft"}}';
    expect(specFingerprint(base)).toBe(createHash('sha256').update(canonical).digest('hex'));
  });

  it('is the same for two texts that differ in comments and key order, and differs when a value differs', () => {
    const a = entry('home:\n  route: /\n  purpose: Home\n  tags: [a, b]\n  status: draft\n', 'home');
    const b = entry('# top\nhome:\n  status: draft # st\n  tags:\n    - a\n    - b\n  purpose: Home\n  route: /\n', 'home');
    const c = entry('home:\n  route: /\n  purpose: Home\n  tags: [a, c]\n  status: draft\n', 'home');
    expect(specFingerprint(a)).toBe(specFingerprint(b));
    expect(specFingerprint(a)).not.toBe(specFingerprint(c));
  });

  it('differs when only the body differs, and when a list is in another order', () => {
    expect(specFingerprint({ ...base, body: 'x' })).not.toBe(specFingerprint(base));
    const fm = (invariants: string[]) => ({ ...base, frontmatter: { ...base.frontmatter, invariants } });
    expect(specFingerprint(fm(['a', 'b']))).not.toBe(specFingerprint(fm(['b', 'a'])));
  });

  it('is the same for a .md spec and a compact entry that parse alike', () => {
    const fromMd = md('---\nroute: /\npurpose: Home\nstatus: draft\n---\n');
    const fromYaml = entry('home:\n  route: /\n  purpose: Home\n', 'home');
    expect(specFingerprint(fromMd)).toBe(specFingerprint(fromYaml));
  });
});
