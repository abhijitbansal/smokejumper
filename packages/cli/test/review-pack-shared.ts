import { routeSlug, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { richReport } from './report-fixture';

export const RUN_DIR = '/runs/20261206-090000-abcd';

export function pg(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return {
    route,
    url: `http://localhost:3100${route}`,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 100,
    metrics: {},
    // the name a run gives the file (`pageKey`): the pack names no other
    screenshot: `screenshots/${routeSlug(route)}@${viewport}.png`,
    snapshot: `snapshots/${routeSlug(route)}@${viewport}.yml`,
    ...over,
  };
}

export function fnd(i: number, route: string, over: Partial<Finding> = {}): Finding {
  const base = richReport().findings[1] as Finding; // an overflow finding, high, gating
  return { ...base, id: `f${i}`, fingerprint: `fp${i}`, route, url: `http://localhost:3100${route}`, ...over };
}

export function reportOf(pages: PageResult[], findings: Finding[] = []): Report {
  return { ...richReport(), pages, findings };
}

export const threeWidths = (route: string): PageResult[] => [375, 768, 1440].map((w) => pg(route, w));
