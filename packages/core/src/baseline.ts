import { ConfigError } from '@smokejumper/spec';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Baseline, Finding } from './types';

export async function readBaseline(file: string): Promise<Baseline | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  let data: Baseline;
  try {
    data = JSON.parse(text) as Baseline;
  } catch {
    throw new ConfigError(`${file} is not valid JSON, so it is not a smokejumper baseline`);
  }
  if (data === null || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.entries)) {
    throw new ConfigError(`${file} is not a smokejumper baseline (expected version 1)`);
  }
  return data;
}

export async function writeBaseline(file: string, findings: Finding[]): Promise<Baseline> {
  const byFingerprint = new Map<string, Baseline['entries'][number]>();
  for (const f of findings) {
    byFingerprint.set(f.fingerprint, { fingerprint: f.fingerprint, source: f.source, route: f.route, message: f.message });
  }
  const baseline: Baseline = {
    version: 1,
    createdAt: new Date().toISOString(),
    entries: [...byFingerprint.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(baseline, null, 2) + '\n');
  return baseline;
}
