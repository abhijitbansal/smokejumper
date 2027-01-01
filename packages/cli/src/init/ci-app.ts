/**
 * What `ci.app` is for a project (D683): how the app starts, or which folder of ready pages is served, and the address it answers on.
 * Read from the project's own files. Every value comes from a fixed set, a port, or the origin and path of `baseURL`, so none of
 * them can bring YAML or an expression of its own into a file.
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_REFERENCE } from '@smokejumper/spec';
import { scalar } from './config-template';
import type { Project } from './workflow-project';

export interface CiApp {
  start?: string;
  serve?: string;
  url: string;
  /** what was assumed and not read, by the setting it is about */
  marks: { serve?: string; url?: string };
}

/** Where a site of plain files keeps its pages, the likeliest first: GitHub Pages reads `docs`. */
export const PAGE_FOLDERS = ['docs', 'site', 'public', '.'] as const;
/** The address of a served folder. Any free port does, since smokejumper is the server. */
const SERVED_URL = 'http://localhost:4173';

/** The folders of `PAGE_FOLDERS` with an `index.html`. A link is not followed, as everywhere in `init`. */
export async function pageFolders(cwd: string): Promise<string[]> {
  const isReal = async (path: string, kind: 'isFile' | 'isDirectory'): Promise<boolean> => (await lstat(path).catch(() => null))?.[kind]() ?? false;
  const found: string[] = [];
  for (const folder of PAGE_FOLDERS) {
    if ((await isReal(join(cwd, folder), 'isDirectory')) && (await isReal(join(cwd, folder, 'index.html'), 'isFile'))) found.push(folder);
  }
  return found;
}

function startCommand({ manager, scripts }: Project): { command: string; script: string } | null {
  if (scripts.start !== null) return { command: `${manager} start`, script: scripts.start };
  if (scripts.preview !== null) return { command: `${manager} run preview`, script: scripts.preview };
  return null;
}

/** The port a script states, or else the one its tool takes by default. */
function portOf(script: string): { port: number; why: string } | null {
  const stated = /(?:^|\s)(?:(?:--port|-p)[= ]|PORT=)(\d{2,5})(?=\s|$)/.exec(script)?.[1];
  if (stated !== undefined) return Number(stated) > 65_535 ? null : { port: Number(stated), why: '' };
  const tools: ReadonlyArray<readonly [RegExp, number, string]> = [
    [/^next (?:start|dev)(?=\s|$)/, 3000, 'next'],
    [/^vite preview(?=\s|$)/, 4173, 'vite preview'],
    [/^astro (?:preview|dev)(?=\s|$)/, 4321, 'astro'],
    [/^vite(?: dev| serve)?(?=\s+-|\s*$)/, 5173, 'vite'],
  ];
  const found = tools.find(([pattern]) => pattern.test(script.trim()));
  return found === undefined ? null : { port: found[1], why: `${found[2]} serves ${found[1]} by default` };
}

/** `baseURL` of the config when it is an address on the runner itself: anything else is not the app this job starts. */
function localURL(baseURL: string | null): URL | null {
  if (baseURL === null || !URL.canParse(baseURL)) return null;
  const url = new URL(baseURL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return local && (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && url.search === '' ? url : null;
}

/** The address the started app answers on: from its script, else from the config, else the usual one. */
function addressOf(baseURL: string | null, script: string): { url: string; why: string } {
  const config = localURL(baseURL);
  const found = portOf(script);
  const path = config === null || config.pathname === '/' ? '' : config.pathname;
  if (found !== null) return { url: `http://localhost:${found.port}${path}`, why: found.why };
  const ask = 'is it where your start command serves?';
  // origin and path only: a path is percent-encoded, a fragment is not, and `${{ }}` in a workflow would be evaluated by GitHub
  return config === null ? { url: 'http://localhost:3000', why: ask } : { url: `${config.origin}${path}`, why: `taken from baseURL: ${ask}` };
}

/** Null when nothing in the project says it: `whyNoApp` has the reason. */
export function ciAppFor(project: Project, folders: readonly string[], baseURL: string | null): CiApp | null {
  const start = startCommand(project);
  if (start !== null) {
    const { url, why } = addressOf(baseURL, start.script);
    return { start: start.command, url, marks: why === '' ? {} : { url: why } };
  }
  const [serve] = folders;
  // what a build has not made yet is not in the repository, and the index.html that is there is its source
  if (serve === undefined || project.scripts.build) return null;
  return { serve, url: SERVED_URL, marks: { serve: `${serve === '.' ? 'this folder' : serve} holds an index.html` } };
}

export const whyNoApp = (project: Project): string =>
  project.hasManifest ? 'package.json has no start or preview script' : 'there is no package.json, and no index.html in docs, site, public or this folder';

export const REPORT_ONLY = 'report only: look at the first results, then remove this line';

/** The values of `ci.app` as they stand in the file, each with its mark. */
export function appValues({ start, serve, url, marks }: CiApp): Record<string, string> {
  const marked = (value: string, mark: string | undefined): string => (mark === undefined ? value : `${value}  # CHECK: ${mark}`);
  return {
    ...(start === undefined ? {} : { start }),
    ...(serve === undefined ? {} : { serve: marked(serve, marks.serve) }),
    url: marked(url, marks.url),
  };
}

/**
 * The `ci` block that `init --ci` writes or prints, by the path below `ci`, each value as it stands in the file (D706): every setting
 * with a default, from the table, so that a new one shows up by itself; report only; and how the app starts when the project says it.
 */
export function blockValues(app: CiApp | null): Record<string, string> {
  const values: Record<string, string> = app === null ? {} : Object.fromEntries(Object.entries(appValues(app)).map(([key, value]) => [`app.${key}`, value]));
  for (const row of CONFIG_REFERENCE) {
    if (row.section === 'ci' && row.default !== undefined) values[row.path.slice('ci.'.length)] = row.path === 'ci.gate' ? `false  # ${REPORT_ONLY}` : scalar(row.default);
  }
  return values;
}

/** The whole block, to paste into a config that has none. */
export function blockLines(app: CiApp | null): string[] {
  const values = Object.entries(blockValues(app));
  const ofApp = values.filter(([path]) => path.startsWith('app.'));
  return ['ci:', ...values.filter((entry) => !ofApp.includes(entry)).map(([key, value]) => `  ${key}: ${value}`), '  app:', ...ofApp.map(([path, value]) => `    ${path.slice('app.'.length)}: ${value}`)];
}

/** For a block that is there, each key by its path, since that block may be written in any way and hold an `app`. */
export const pathLines = (app: CiApp): string[] => Object.entries(appValues(app)).map(([key, value]) => `  ci.app.${key}: ${value}`);
