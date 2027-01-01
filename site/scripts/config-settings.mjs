// Checks the YAML the site shows against the settings the loader knows (packages/spec/src/config-reference.ts).
// Two shapes: a run of lines of the file `init` writes (checkExcerpt: a setting that is off must be at its default),
// and a small example config (checkBlock: its values are the reader's own, its setting names must exist).
// The reference is read as text: the site installs no workspace package, so nothing here can import it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REFERENCE = 'packages/spec/src/config-reference.ts';

/**
 * The settings that hold entries of their own, which the reference gives one row. `named`: the reader picks a name
 * first (a sign-in, a header, a model). `keys`: what an entry takes (packages/spec/src/{config,ignore,screens}.ts).
 */
const RECORDS = {
  auth: { named: true, keys: ['storageState', 'setup', 'env'] },
  'http.headers': { named: true, keys: [] },
  'http.credentials': { named: false, keys: ['username', 'password'] },
  'model.pricing': { named: true, keys: ['inputPerMTok', 'outputPerMTok'] },
  viewports: { named: false, keys: ['name', 'width', 'height', 'ratio'] },
  ignore: { named: false, keys: ['check', 'rule', 'route', 'match', 'reason'] },
};

/** `key: value` or `key:` on its own, with an optional list mark; the value of a glob or a reference stays whole. */
const SETTING = /^( *)(- )?([\w-]+):(?: (.+))?$/;
/** An entry of a list that is one value, such as `- phone` or `- '**\/login'`. */
const ITEM = /^ *- (?![\w-]+:(?: |$))\S/;
/** The values `init` detects in a project; the template builds a live line around them. */
const DETECTED = /http:\/\/localhost:3000|\bgeneric\b|smokejumper\/auth\.setup\.m?ts/;

export function readConfigSources(repoRoot) {
  const read = (path) => readFileSync(join(repoRoot, path), 'utf8');
  const screens = /DEFAULT_VIEWPORTS[^=]*= (\[[^\]]*\]);/.exec(read('packages/spec/src/screens.ts'))?.[1];
  if (!screens) throw new Error('DEFAULT_VIEWPORTS is no longer a list in packages/spec/src/screens.ts');
  // the reference names the list, so its value is put in place before a default is read from it
  const referenceSrc = read(REFERENCE).replaceAll('[...DEFAULT_VIEWPORTS]', () => screens);
  const templateSrc = read('packages/cli/src/init/config-template.ts');
  const signIn = /SIGN_IN_VARIABLES[^=]*= (\[[^\]]*\]);/.exec(read('packages/cli/src/init/ci-login.ts'))?.[1];
  if (!signIn) throw new Error('SIGN_IN_VARIABLES is no longer a list in packages/cli/src/init/ci-login.ts');
  const rows = new Map();
  for (const line of referenceSrc.split('\n')) {
    const path = /\brow\('([\w.-]+)'/.exec(line)?.[1];
    const perf = /^ *perfThreshold\('(\w+)'/.exec(line)?.[1];
    const rule = /^ *securityRule\('([\w-]+)'/.exec(line)?.[1];
    if (path) rows.set(path, line.trim());
    if (perf) rows.set(`perf.${perf}`, line.trim());
    if (rule) rows.set(`checks.security.rules.${rule}`, line.trim());
  }
  if (!rows.has('baseURL')) throw new Error(`no row was read from ${REFERENCE}`);
  // A `${...}` of the YAML stands in a template literal of config-template.ts, where it is written with a backslash.
  // The list of variables is a name in the template too: its value is put in place, as the YAML of the file writes it.
  const templateText = templateSrc.replaceAll('\\${', '${').replaceAll('SIGN_IN_VARIABLES', () => signIn.replaceAll("'", ''));
  return { rows, referenceSrc, templateSrc, templateText };
}

function isSetting(rows, parts) {
  const path = parts.join('.');
  if (rows.has(path) || [...rows.keys()].some((row) => row.startsWith(`${path}.`))) return true;
  return Object.entries(RECORDS).some(([record, { named, keys }]) => {
    if (!path.startsWith(`${record}.`)) return false;
    const rest = parts.slice(record.split('.').length);
    if (!named) return rest.length === 1 && keys.includes(rest[0]);
    return rest.length === 1 || (rest.length === 2 && keys.includes(rest[1]));
  });
}

/** The path of each setting line, from the indentation of the lines above it. */
function pathReader() {
  let open = [];
  return ([, indent, mark = '', key]) => {
    const depth = indent.length + mark.length;
    open = [...open.filter((o) => o.depth < depth), { depth, key }];
    return open.map((o) => o.key);
  };
}

// A YAML value of a setting that is off, as config-reference.ts writes the same default in code.
const quoted = (value) => (/^(-?\d+(\.\d+)?|true|false|'.*')$/.test(value) ? value : `'${value}'`);
const asCode = (value) => (value.startsWith('[') ? `[${value.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean).map(quoted).join(', ')}]` : quoted(value));

const inSources = ({ referenceSrc, templateText }, prose) => {
  const text = prose.trim().replace(/^Example\. /, '');
  return templateText.includes(text) || referenceSrc.includes(text);
};

/** A line `init` leaves on: the template writes it with yaml('key', value), or as a key of such a value. */
function checkLive({ templateSrc, templateText }, match) {
  const [, indent, , key, value = ''] = match;
  const problems = [];
  if (!templateSrc.includes(indent ? `${key}:` : `yaml('${key}'`)) problems.push(`config-template.ts writes no key "${key}"`);
  for (const piece of value.split(DETECTED).map((v) => v.trim()).filter(Boolean)) {
    if (!templateText.includes(piece)) problems.push(`"${piece}" not found in config-template.ts`);
  }
  return problems;
}

/**
 * A line that is off has one `# ` in front. Under it stands a setting (at its default), an explanation (which may have
 * a mark of its own, inside a block) or an example of a setting that has no default (two marks).
 */
function checkOff(sources, inner, pathOf) {
  const second = /^( *)# (.*)$/.exec(inner);
  const text = second ? `${second[1]}${second[2]}` : inner;
  const match = SETTING.exec(text);
  if (!match || match[3] === 'yaml-language-server') return inSources(sources, text) ? [] : ['not found in config-template.ts or config-reference.ts'];
  const path = pathOf(match).join('.');
  const value = match[4];
  if (!isSetting(sources.rows, path.split('.'))) return [`no setting ${path} in ${REFERENCE}`];
  if (second || value === undefined) return [];
  const row = sources.rows.get(path);
  return row?.includes(`default: ${asCode(value)}`) ? [] : [`the reference gives another default for ${path}: ${row ?? 'no row'}`];
}

/** Lines of the file `init` writes, as one run. */
export function checkExcerpt(sources, lines) {
  const pathOf = pathReader();
  return lines.flatMap((raw) => {
    if (!raw.trim()) return [];
    const off = /^# (.*)$/.exec(raw)?.[1];
    let found;
    if (off !== undefined) found = checkOff(sources, off, pathOf);
    else {
      const match = SETTING.exec(raw);
      if (!match) found = ['not a comment and not a "key: value" line'];
      else {
        pathOf(match);
        found = checkLive(sources, match);
      }
    }
    return found.map((problem) => `"${raw.trim()}": ${problem}`);
  });
}

/** An example config: every setting it names exists. It may not write a block as `{ }`, which this cannot read. */
export function checkBlock(sources, lines) {
  const pathOf = pathReader();
  const problems = [];
  let found = 0;
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const match = SETTING.exec(raw);
    if (!match || match[4]?.startsWith('{')) {
      if (!ITEM.test(raw)) problems.push(`"${raw.trim()}": not a "key: value" line, a "key:" line or a list entry`);
      continue;
    }
    found += 1;
    const path = pathOf(match);
    if (!isSetting(sources.rows, path)) problems.push(`no setting ${path.join('.')} in ${REFERENCE}`);
  }
  if (!found) problems.push('the block names no setting');
  return problems;
}
