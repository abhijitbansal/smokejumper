import { DIGEST_MESSAGE_MAX, type FindingRec, type FlowRec, type PageRec, type RunRec } from '../src/compare/record';

/** Every check of the default set: a run that looked at all of them. */
export const ALL_CHECKS = ['a11y', 'broken-links', 'console', 'duplicate-requests', 'failed-requests', 'overflow', 'perf', 'security', 'vitals'];

export const WIDTHS = [375, 1440] as const;

export type FindingOver = Partial<FindingRec>;

/** A finding of the console check on `/a` at 375. The fingerprint is made from the source, the route and the rule, the group key from the source and the rule. */
export function finding(over: FindingOver = {}): FindingRec {
  const source = over.source ?? 'console';
  const route = over.route ?? '/a';
  const rule = over.rule ?? null;
  const fingerprint = over.fingerprint ?? `fp|${source}|${route}|${rule ?? ''}|${over.flowId ?? ''}`;
  return {
    fingerprint,
    groupKey: over.groupKey ?? `gk|${source}|${rule ?? ''}|${over.flowId === undefined ? '' : 'flow'}`,
    id: over.id ?? fingerprint.slice(-12),
    source,
    route,
    rule,
    subject: over.subject ?? null,
    flowId: over.flowId ?? null,
    specFile: over.specFile ?? null,
    measured: over.measured ?? null,
    paths: over.paths ?? [route],
    pathsCut: false,
    viewports: [375],
    severity: 'medium',
    status: 'new',
    gating: false,
    suppressed: over.status === 'suppressed',
    message: `${source} on ${route}`.slice(0, DIGEST_MESSAGE_MAX),
    omitted: false,
    landing: false,
    // an origin that is not known counts as another one, so a finding of the fixture is about another origin unless a test says it is not
    otherOrigin: true,
    linkPath: null,
    fullPaths: new Map(),
    failedAt: [],
    ...over,
  };
}

export function page(route: string, viewport: number, over: Partial<PageRec> = {}): PageRec {
  return { route, path: route, viewport, kind: 'page', skipped: false, refused: false, redirected: false, ok: true, unfinished: [], capped: [], lcpMs: 1000, cls: 0, inpMs: 50, requestLog: null, ...over };
}

/** The steps of the flows of the fixture: a flow that ran to its end got through all of them. */
export const FLOW_STEPS = 3;

/** A flow of the spec `checkout` that ran to its end; `finished: false` alone is a flow that never started, `{ finished: false, reached: 1 }` one that stopped after one step. */
export function flow(route: string, viewport: number, over: Partial<FlowRec> = {}): FlowRec {
  const finished = over.finished ?? true;
  return { route, specId: 'checkout', flowId: 'checkout', viewport, finished, reached: finished ? FLOW_STEPS : null, steps: new Map(), expect: null, ...over };
}

export interface RunOver extends Partial<Omit<RunRec, 'looked' | 'pages'>> {
  /** the routes the run loaded, each at every width of `widths` */
  routes?: readonly string[];
  widths?: readonly number[];
  pages?: readonly PageRec[];
  checks?: readonly string[];
  rulesOff?: readonly string[];
  pageOver?: Partial<PageRec>;
}

/** A run that looked at `/a` at 375 with every check, and has the findings it is given. */
export function run(over: RunOver = {}): RunRec {
  const { routes = ['/a'], widths = [375], checks = ALL_CHECKS, rulesOff = [], pageOver = {}, pages, ...rest } = over;
  return {
    runId: '20261221-090000-a1b2',
    ref: '20261221-090000-a1b2',
    name: null,
    command: 'crawl',
    baseURL: 'http://localhost:3000',
    startedAt: '2026-12-21T09:00:00.000Z',
    toolVersion: '0.4.0',
    verdict: 'PASS',
    devServer: false,
    crawlAuth: null,
    httpAccess: false,
    commit: null,
    branch: null,
    recorded: true,
    crawl: false,
    looked: { checks: new Set(checks), rulesOff: new Set(rulesOff) },
    pages: pages ?? routes.flatMap((route) => widths.map((w) => page(route, w, pageOver))),
    flows: [],
    findings: [],
    pageCount: 1,
    must: 0,
    should: 0,
    settings: null,
    settingItems: new Map(),
    settingDefaults: new Set(),
    noJudge: null,
    crawlCut: false,
    screens: [],
    excluded: null,
    asked: null,
    ...rest,
  };
}
