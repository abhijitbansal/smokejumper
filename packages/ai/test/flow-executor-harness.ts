import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { silentLogger } from '@smokejumper/core';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { Budget, createFlowExecutor, createLlmLogger, createModelClient, type ModelClient } from '../src/index';
import type { FakeModel } from './helpers/fake-model';

export const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
export const FILL_STEP = 'Fill shipping address with fixture data';
export const FILL_REPLY = {
  actions: [
    { kind: 'fill', target: { label: 'Full name' }, value: 'Jane Tester' },
    { kind: 'fill', target: { label: 'Street' }, value: '1 Test Street' },
  ],
};
export const QUICK = { resolveMs: 300, actionMs: 1500, idleMs: 400, settleMs: 20 };

export const spec = (page: string, flow: string, extra = ''): Spec =>
  parseSpec(`---\nroute: /flow\nurl: /${page}\npurpose: p\nflows:\n${flow}${extra}status: approved\n---\n`, '/r/specs/flow.md', '/r').spec;
export const PLACE_ORDER = `  - id: place-order\n    steps:\n      - ${FILL_STEP}\n      - Select Standard shipping\n      - Click Place order\n    expect: 'shows "Order #"'\n`;
export const placeOrder = (page = 'flow.html') => spec(page, PLACE_ORDER);

export const client = (fake: FakeModel, maxUsd = 10): ModelClient =>
  createModelClient({
    provider: fake.provider,
    budget: new Budget({ maxUsd, deadline: Number.POSITIVE_INFINITY }),
    logger: createLlmLogger('/dev/null'),
    baseURL: 'https://api.anthropic.com/v1',
  });
/** `resolveMs` is also how long an assertion of `expect` is given; 5000 is the product's own. */
export const executor = (cacheDir: string, c: ModelClient | null, resolveMs = QUICK.resolveMs) =>
  createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, resolveMs } });

// a longer locator wait, so a redirect started by an earlier action has landed before the wait ends
export const patientExecutor = (cacheDir: string, c: ModelClient | null) =>
  createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, resolveMs: 1500 } });

export const cacheFile = (dir: string) => join(dir, 'flow.json');
export const readCache = async (dir: string) => JSON.parse(await readFile(cacheFile(dir), 'utf8')) as { entries: Record<string, { kind: string; resolvedBy: string; healedFrom?: unknown; actions?: unknown[]; assertions?: unknown[] }> };
