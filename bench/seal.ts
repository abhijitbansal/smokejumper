import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';

/** Every file under a folder, as paths from it with `/`, sorted. */
export function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).split(sep).join('/'))
    .sort();
}

const digest = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

type Wanted = (file: string) => boolean;
const all: Wanted = () => true;

/** Writes the hash of every (wanted) file under `folder`, in the form `shasum -a 256 -c` reads. Never twice. */
export function seal(folder: string, target: string, wanted: Wanted = all): string[] {
  if (existsSync(target)) throw new Error(`${target} exists: a seal is never written again`);
  const files = filesUnder(folder).filter(wanted);
  if (files.length === 0) throw new Error(`${folder} holds no file to seal`);
  const lines = files.map((file) => `${digest(join(folder, file))}  ${file}`);
  writeFileSync(target, `${lines.join('\n')}\n`, { flag: 'wx' });
  return lines;
}

/** The seal of one file, beside it. Only the file is read: what else lies in its folder may be anything. */
export const sealFile = (path: string): void => writeFileSync(`${path}.sha256`, `${digest(path)}  ${basename(path)}\n`, { flag: 'wx' });

function brokenFile(path: string): string[] {
  if (!existsSync(`${path}.sha256`)) return [`there is no seal ${basename(path)}.sha256`];
  return readFileSync(`${path}.sha256`, 'utf8') === `${digest(path)}  ${basename(path)}\n` ? [] : [`${basename(path)} changed`];
}

/** One file, or a folder, that an earlier scoring handed on: its seal stands beside it. */
export function refuseUnsealed(path: string, isFolder: boolean): void {
  const broken = isFolder ? brokenSeals(path, `${path}.sha256`) : brokenFile(path);
  if (broken.length > 0) throw new Error(`${path} is not as it was sealed: ${broken.slice(0, 5).join(', ')}`);
}

/** What no longer fits the seal, one line each; empty when it holds. */
export function brokenSeals(folder: string, sealFile: string, wanted: Wanted = all): string[] {
  if (!existsSync(sealFile)) return [`there is no seal ${basename(sealFile)}`];
  const sealed = new Map(
    readFileSync(sealFile, 'utf8').split('\n').filter((line) => line !== '').map((line) => [line.slice(66).replace(/^\.\//, ''), line.slice(0, 64)] as const).filter(([file]) => wanted(file)),
  );
  const now = new Set(existsSync(folder) ? filesUnder(folder).filter(wanted) : []);
  const broken = [...sealed].flatMap(([file, hash]) => (!now.has(file) ? [`${file} is gone`] : digest(join(folder, file)) !== hash ? [`${file} changed`] : []));
  return [...broken, ...[...now].filter((file) => !sealed.has(file)).map((file) => `${file} is new`)];
}
