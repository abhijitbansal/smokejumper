import { ReportSchema, type Report } from '@smokejumper/core';

export function renderJson(report: Report): string {
  return JSON.stringify(ReportSchema.parse(report), null, 2) + '\n';
}
