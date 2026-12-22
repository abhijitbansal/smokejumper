// `plan` writes what it read of a page into files that are committed or sent to a model: a known secret of the run is masked in
// all of them, as `run --changed` masks its drafts (D427). The page gives the value back in its title, its text, a link and, by
// the model, in the draft and its flows.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { runCli, tempProject } from './helpers';

const SECRET = 'hunter2-long-value';
const HEAD = SECRET.slice(0, 8);
// a whole page of its own: the shared helper `page` sets a title, and the title is one of the places
const HOME = `<!doctype html><html lang="en"><head><title>Key ${SECRET}</title></head><body><h1>Your key is ${SECRET}</h1><a href="/keys/${SECRET}">keys</a><button>Go</button></body></html>`;
const ANSWER = {
  purpose: `Shows the key ${SECRET}.`,
  summary: `The page holds ${SECRET}.`,
  flows: [{ id: 'go', steps: [`Click ${SECRET}`], expect: `shows "${SECRET}"` }],
  invariants: [`The key ${SECRET} is shown`],
};

/** An answer that puts the value into names: a flow id and a tag, whose shape has no room for the mark. */
const NAMED_FLOWS = [{ id: `show-${SECRET}`, steps: [`Click ${SECRET}`] }];

let site: TestServer;
let fake: FakeOpenAI;
let modelAnswer: object = ANSWER;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html(HOME) } });
  fake = await startFakeOpenAI(() => ({ body: chatCompletion(JSON.stringify(modelAnswer), { prompt_tokens: 10, completion_tokens: 10 }) }));
});
afterAll(async () => {
  await site.close();
  await fake.close();
});

const project = (http: string = `http: { headers: { 'x-api-key': '${SECRET}' } }, `): Promise<string> =>
  tempProject(
    {
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], ${http}model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } } });\n`,
    },
    { linkCli: true },
  );

/** Every text file of the specs folder and the runs folder under `dir`, by path. */
async function written(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const folder of ['smokejumper', '.smokejumper']) {
    const entries = await readdir(join(dir, folder), { recursive: true, withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = join(entry.parentPath, entry.name);
      if (entry.isFile() && !/\.(png|jpe?g)$/.test(file)) out.set(file, await readFile(file, 'utf8'));
    }
  }
  return out;
}

const textOf = (files: Map<string, string>, name: string): string =>
  [...files].filter(([file]) => basename(file) === name).map(([, text]) => text).join('\n');
const holding = (files: Map<string, string>): string[] => [...files].filter(([, text]) => text.includes(HEAD)).map(([file]) => basename(file));

/** Writes an agent's answer beside the pack that `plan` printed, ingests it and returns the files without the answer. */
async function ingest(dir: string, packMd: string, answer: unknown): Promise<{ code: number | null; files: Map<string, string> }> {
  const file = join(dirname(packMd.trim()), 'answer.json');
  await writeFile(file, JSON.stringify(answer));
  const r = await runCli(['plan', '--ingest', file], { cwd: dir });
  const files = await written(dir);
  for (const path of [...files.keys()]) if (basename(path) === 'answer.json') files.delete(path);
  return { code: r.code, files };
}

describe('a known secret that a page gives back to plan', () => {
  it('is in no draft, proposal or model log when the model drafts, and was not sent to the model', { timeout: 60_000 }, async () => {
    const dir = await project();
    const before = fake.requests.length;

    const r = await runCli(['plan', '/'], { cwd: dir });
    const files = await written(dir);

    expect(r.code).toBe(0);
    expect(textOf(files, 'specs.yaml')).toContain('Shows the key REDACTED.');
    expect(textOf(files, 'spec-proposals.json')).toContain('Click REDACTED');
    expect(textOf(files, 'llm.jsonl')).toContain('REDACTED');
    expect(holding(files)).toEqual([]);
    expect(JSON.stringify(fake.requests.slice(before).map((request) => request.body))).not.toContain(HEAD);
    expect(r.stderr).not.toContain(HEAD);
  });

  it('is in no file of a plan pack, nor in the drafts of an answer that quotes it', { timeout: 60_000 }, async () => {
    const dir = await project();

    const packed = await runCli(['plan', '--pack', '/'], { cwd: dir });
    const pack = await written(dir);

    expect(packed.code).toBe(0);
    expect(textOf(pack, 'pack.json')).toContain('Key REDACTED');
    expect(textOf(pack, '1.yml')).toContain('Your key is REDACTED');
    expect(textOf(pack, 'pack.md')).toContain('/keys/REDACTED');
    expect(holding(pack)).toEqual([]);

    // an agent that read the value off the screenshot writes it in its answer
    const ingested = await ingest(dir, packed.stdout, { drafter: {}, drafts: [{ route: '/', ...ANSWER }] });

    expect(ingested.code).toBe(0);
    expect(textOf(ingested.files, 'specs.yaml')).toContain('Shows the key REDACTED.');
    expect(textOf(ingested.files, 'spec-proposals.json')).toContain('Click REDACTED');
    expect(holding(ingested.files)).toEqual([]);
  });

  it('is in no file of a refresh pack, nor in the proposals of an answer that quotes it', { timeout: 60_000 }, async () => {
    const dir = await project();
    await runCli(['plan', '--no-model', '/'], { cwd: dir });

    const packed = await runCli(['plan', '--refresh'], { cwd: dir });
    const pack = await written(dir);

    expect(packed.code).toBe(0);
    expect(textOf(pack, '1.yml')).toContain('Your key is REDACTED');
    expect(holding(pack)).toEqual([]);

    const ingested = await ingest(dir, packed.stdout, { drafter: {}, specUpdates: [{ specId: 'index', purpose: `Shows the key ${SECRET}.` }] });

    expect(ingested.code).toBe(0);
    expect(textOf(ingested.files, 'spec-proposals.json')).toContain('Shows the key REDACTED.');
    expect(holding(ingested.files)).toEqual([]);
  });

  it('keeps a flow id that holds the value, which is a name, when the model drafts', { timeout: 60_000 }, async () => {
    const dir = await project();
    modelAnswer = { ...ANSWER, flows: NAMED_FLOWS };

    const r = await runCli(['plan', '/'], { cwd: dir }).finally(() => (modelAnswer = ANSWER));
    const proposals = textOf(await written(dir), 'spec-proposals.json');

    expect(r.code).toBe(0);
    expect(proposals).toContain(`show-${SECRET}`);
    expect(proposals).toContain('Click REDACTED');
  });

  it('keeps a flow id and a tag that hold the value in the draft of an answer to a pack', { timeout: 60_000 }, async () => {
    const dir = await project();
    const packed = await runCli(['plan', '--pack', '/'], { cwd: dir });

    const ingested = await ingest(dir, packed.stdout, { drafter: {}, drafts: [{ route: '/', ...ANSWER, flows: NAMED_FLOWS, tags: [SECRET] }] });

    expect(ingested.code).toBe(0);
    expect(textOf(ingested.files, 'specs.yaml')).toContain(SECRET);
    expect(textOf(ingested.files, 'specs.yaml')).toContain('Shows the key REDACTED.');
    expect(textOf(ingested.files, 'spec-proposals.json')).toContain(`show-${SECRET}`);
    expect(textOf(ingested.files, 'spec-proposals.json')).toContain('Click REDACTED');
  });

  it('keeps a flow id and a tag that hold the value in the updates of an answer to a refresh pack', { timeout: 60_000 }, async () => {
    const dir = await project();
    await runCli(['plan', '--no-model', '/'], { cwd: dir });
    const packed = await runCli(['plan', '--refresh'], { cwd: dir });

    const ingested = await ingest(dir, packed.stdout, { drafter: {}, specUpdates: [{ specId: 'index', flows: NAMED_FLOWS, tags: [SECRET] }] });
    const proposals = textOf(ingested.files, 'spec-proposals.json');

    expect(ingested.code).toBe(0);
    expect(proposals).toContain(`show-${SECRET}`);
    expect(proposals).toContain('Click REDACTED');
    expect([...ingested.files.values()].join('\n')).not.toContain('- REDACTED');
  });

  it('control: the same value is written as the page gives it when the run holds no such secret', { timeout: 60_000 }, async () => {
    const dir = await project('');

    const packed = await runCli(['plan', '--pack', '/'], { cwd: dir });
    const pack = await written(dir);

    expect(packed.code).toBe(0);
    expect(textOf(pack, '1.yml')).toContain(`Your key is ${SECRET}`);
    expect(textOf(pack, 'pack.json')).toContain(`Key ${SECRET}`);
  });
});
