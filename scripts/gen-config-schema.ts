import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Writes packages/cli/config.schema.json, the JSON Schema an editor reads for smokejumper.config.yaml (D428).
// Run it again after any change to a config setting or to its explanation in CONFIG_REFERENCE:
//   npx -y pnpm@12.23.0 gen:config-schema
// An argument names another file to write; the test that looks for an out-of-date schema uses it.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(process.argv[2] ?? join(root, 'packages', 'cli', 'config.schema.json'));

// The libraries export TypeScript source and name their files without an extension, which Node alone does not resolve.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.')) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});
const { configJsonSchema } = await import('../packages/spec/src/config-json-schema.ts');
writeFileSync(target, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
console.log(`wrote ${relative(root, target)}`);
