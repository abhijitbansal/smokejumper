// The JSON Schema an editor reads for smokejumper.config.yaml (D428), made from the loader's own zod schema and the explanations of
// CONFIG_REFERENCE. It checks shapes, types, ranges and unknown keys. The rules that span settings (two screens of one width, a
// `crawl.auth` that names no sign-in) stay with the loader, so the schema takes a few files that the loader refuses, never the
// other way round. `scripts/gen-config-schema.ts` writes it to packages/cli/config.schema.json.
import { z } from 'zod';
import { ConfigSchema } from './config';
import { CONFIG_REFERENCE } from './config-reference';
import { VIEWPORT_ENTRY_JSON_SCHEMA } from './screens';

export type JsonSchema = Record<string, unknown>;

const isNode = (value: unknown): value is JsonSchema => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The loader puts the value of `${NAME}` into any text, so a setting that takes fixed words takes a reference too. Without this an
 * editor would mark `framework: ${APP_FRAMEWORK}` as wrong.
 */
const REFERENCE: JsonSchema = { type: 'string', pattern: '\\$\\{' };
const isFixedText = (node: JsonSchema): boolean => node.type === 'string' && ('enum' in node || 'pattern' in node);

/**
 * One node of the zod output, corrected: the loader refuses an unknown key everywhere (zod marks only its strict objects), and a
 * fixed text takes a reference. Names of the user's own (`propertyNames`) are never substituted, so they are left as they are.
 */
function corrected(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(corrected);
  if (!isNode(value)) return value;
  const node = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === 'propertyNames' ? inner : corrected(inner)]));
  if ('properties' in node && !('additionalProperties' in node)) node.additionalProperties = false;
  if (!isFixedText(node)) return node;
  const { default: fallback, ...rest } = node;
  return { anyOf: [rest, REFERENCE], ...(fallback === undefined ? {} : { default: fallback }) };
}

/** The node of a dotted setting path. Throws for a path the schema does not have: the table and the loader would disagree. */
function nodeAt(root: JsonSchema, path: string): JsonSchema {
  return path.split('.').reduce<JsonSchema>((node, key) => {
    const next = isNode(node.properties) ? node.properties[key] : undefined;
    if (!isNode(next)) throw new Error(`CONFIG_REFERENCE row "${path}" is not a setting of the loader`);
    return next;
  }, root);
}

export function configJsonSchema(): JsonSchema {
  const made = z.toJSONSchema(ConfigSchema, { io: 'input', unrepresentable: 'any', target: 'draft-7' }) as JsonSchema;
  const properties = made.properties as Record<string, JsonSchema>;
  // a list of screens is checked by hand in the loader, so zod knows nothing of its entries
  const viewports = { ...properties.viewports, items: VIEWPORT_ENTRY_JSON_SCHEMA };
  const schema = corrected({ ...made, title: 'smokejumper config', properties: { ...properties, viewports } }) as JsonSchema;
  for (const row of CONFIG_REFERENCE) nodeAt(schema, row.path).description = row.doc;
  return schema;
}
