import { gunzipSync } from 'node:zlib';
import { redactDeep } from '@smokejumper/core';

const ELEMENT = /<script type="text\/plain" data-sc-file="([^"]*)" data-sc-type="([^"]*)"( data-sc-gzip)?>([^<]*)<\/script>/g;

/** What a copy to send holds: the bytes of each file as they unpack, by path. */
export function heldFiles(html: string): Map<string, Buffer> {
  return new Map(
    [...html.matchAll(ELEMENT)].map((m) => {
      const stored = Buffer.from(m[4] as string, 'base64');
      return [m[1] as string, m[3] === undefined ? stored : gunzipSync(stored)];
    }),
  );
}

/** The `report.json` that a copy holds: which report it was drawn from. */
export const heldReport = (html: string): unknown => JSON.parse(heldFiles(html).get('report.json')?.toString('utf8') ?? 'null') as unknown;

/** What the copy of a redraw holds as `report.json`: the report of the folder's text, redacted. */
export const redactedReport = (reportJson: string): unknown => redactDeep(JSON.parse(reportJson) as unknown);
