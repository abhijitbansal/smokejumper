import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { brokenSeals, refuseUnsealed, seal, sealFile } from '../bench/seal';
import { newFolder, put } from './helpers/bench-scoring';

const sealed = (): { folder: string; file: string } => {
  const folder = newFolder();
  put(folder, 'A/alpha.json', 'one');
  put(folder, 'A/deep/beta.json', 'two');
  const file = join(folder, 'A.sha256');
  seal(join(folder, 'A'), file);
  return { folder, file };
};

describe('sealFile', () => {
  it('holds one file, whatever lies beside it, and notices a change', () => {
    const folder = newFolder();
    const file = put(folder, 'ledger.json', 'one');
    put(folder, 'closed/x', 'x');
    chmodSync(join(folder, 'closed'), 0);
    sealFile(file);
    expect(() => refuseUnsealed(file, false)).not.toThrow();
    writeFileSync(file, 'two');
    expect(() => refuseUnsealed(file, false)).toThrow('ledger.json changed');
    chmodSync(join(folder, 'closed'), 0o700);
  });
});

describe('seal', () => {
  it('holds while nothing changes', () => {
    const { folder, file } = sealed();
    expect(brokenSeals(join(folder, 'A'), file)).toEqual([]);
  });
  it('names a file that changed, one that is gone and one that is new', () => {
    const { folder, file } = sealed();
    writeFileSync(join(folder, 'A/alpha.json'), 'other');
    rmSync(join(folder, 'A/deep/beta.json'));
    put(folder, 'A/gamma.json', 'three');
    expect(brokenSeals(join(folder, 'A'), file)).toEqual(['alpha.json changed', 'deep/beta.json is gone', 'gamma.json is new']);
  });
  it('is never written over', () => {
    const { folder, file } = sealed();
    expect(() => seal(join(folder, 'A'), file)).toThrow(`${file} exists: a seal is never written again`);
  });
  it('writes the lines that shasum -c reads', () => {
    const folder = newFolder();
    put(folder, 'A/x.txt', 'abc');
    expect(seal(join(folder, 'A'), join(folder, 's'))).toEqual(['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  x.txt']);
  });
  it('does not see the file that a look with the Finder leaves', () => {
    const { folder, file } = sealed();
    put(folder, 'A/.DS_Store', 'x');
    expect(brokenSeals(join(folder, 'A'), file)).toEqual([]);
  });
  it('refuses an empty folder', () => {
    const folder = newFolder();
    expect(() => seal(folder, join(folder, '..', 'never.sha256'))).toThrow('holds no file to seal');
  });
  it('a missing seal is broken', () => {
    const folder = newFolder();
    expect(brokenSeals(folder, join(folder, 'no.sha256'))).toEqual(['there is no seal no.sha256']);
  });
});
