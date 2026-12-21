import { parseSpec, type Spec } from '@smokejumper/spec';
import { buildReport, type Baseline, type ReportMeta, type RunOutcome } from '../src/index';

export const meta: ReportMeta = {
  toolVersion: '0.0.0',
  runId: 'r1',
  mode: 'run',
  baseURL: 'http://localhost:3100',
  devServer: false,
  judge: 'off',
  modelCalls: 0,
  costUsd: 0,
};

export const spec = (id: string, status: 'draft' | 'approved'): Spec =>
  parseSpec(`---\nroute: /${id}\npurpose: p\nstatus: ${status}\n---\n`, `/r/${id}.md`, '/r').spec;

export type Raw = RunOutcome['findings'][number];
export const raw = (over: Partial<Raw> = {}): Raw => ({
  checkId: 'overflow',
  severity: 'high',
  gating: true,
  message: 'm',
  target: 'clip:.card',
  route: '/a',
  url: 'http://localhost:3100/a',
  viewport: 375,
  specId: 'a',
  evidence: {},
  ...over,
});
export const outcome = (findings: Raw[], over: Partial<RunOutcome> = {}): RunOutcome => ({
  pages: [],
  findings,
  flows: [],
  judgments: [],
  judgeInputs: [],
  warnings: [],
  startedAt: '2026-12-03T12:00:00.000Z',
  durationMs: 5,
  budgetExhausted: false,
  ...over,
});
export const build = (findings: Raw[], specs: Spec[] = [spec('a', 'approved')], baseline: Baseline | null = null, over: Partial<RunOutcome> = {}) =>
  buildReport(outcome(findings, over), meta, { baseline, specs });
export const pageOf = (over: Partial<RunOutcome['pages'][number]> = {}): RunOutcome['pages'][number] => ({
  route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {}, ...over,
});

export const flowOf = (over: Partial<RunOutcome['flows'][number]> = {}): RunOutcome['flows'][number] => ({
  specId: 'a', route: '/a', flowId: 'f', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0, ...over,
});
