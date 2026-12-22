# The config is a YAML file (0.4.0)

Status: approved by the owner, 2026-12-21. Decision entry: D428.

## Why

The config was a TypeScript module. Every setting in it is plain data, so a person who does not write JavaScript had to
edit code for nothing, and every command ran the file. The specs are YAML already. Nobody depends on the old format
yet, so it is replaced and not kept beside the new one.

## Goals

- One format, easy to edit, with comments: `smokejumper.config.yaml`.
- Loading a config runs no code.
- Secrets and preview addresses still come from the environment.
- A mistake gives one plain error with the line and what to write, and never prints a value that may be a secret.

Not goals: a converter for old files, JSON or TOML files, numbers or switches from the environment, a change of any setting
or default, a change of `report.json` (`schemaVersion` stays 1).

## Approaches considered

1. **YAML only (chosen).** The parser is a dependency already; least code and docs.
2. YAML, with code configs still loading. More code, two sets of docs, and a config can still run code.
3. JSON or TOML. JSON has no comments; TOML needs a new dependency.

## The file

- Names, in lookup order: `smokejumper.config.yaml`, `smokejumper.config.yml`. Where it is looked for, who must own it and
  the `config: <path>` line stay as they are (D391): the file still decides which address is opened, which headers are sent
  and which sign-in script `auth` runs.
- Keys such as `__proto__` and `constructor` are plain names or unknown settings; they never reach a prototype.
- YAML 1.2 as the `yaml` package reads it, with the same settings, names and nesting as before.
- `--config <file>` takes any name that ends in `.yaml` or `.yml`.

```yaml
# yaml-language-server: $schema=https://unpkg.com/smokejumper/config.schema.json
baseURL: ${PREVIEW_URL:-http://localhost:3000}
framework: nextjs-app
auth:
  user:
    storageState: .auth/user.json
    setup: smokejumper/auth.setup.ts
exclude:
  - '/admin/**'
http:
  headers:
    x-vercel-protection-bypass: ${PREVIEW_BYPASS}
```

## Environment variables

- `${NAME}` is the value of the variable. Unset or empty: an error that names the setting and the variable.
- `${NAME:-text}` is `text` when the variable is unset or empty; `text` may be empty and may not hold `}`.
- `$${` is a literal `${`. A `$` without a brace is plain text. `${` with no closing brace, or a name that is not a variable
  name (`[A-Za-z_][A-Za-z0-9_]*`), is an error.
- They work anywhere inside a text value, more than once, and never in a key. They are replaced after the file is parsed, once,
  so a value can neither add settings nor hold a reference that is read again.
- The result is always text. A setting that takes a number or a switch says that it cannot come from the environment.
- They are read from the environment the command was given (`io.env`).

## Errors

All are a `ConfigError` (exit 2) that starts with the file. A position is `line N, column M`. No message holds a line or a value of
the file, except where the loader printed one already (`got "..."`, never for `http` or `apiOrigins`, and never for a value that
came from `${...}`). The parser's own messages quote the file (`Unresolved alias ...: <text>`), so none is passed on: each parser
error is worded here from its `code`, with a general sentence for a code that is not known. The document is turned into settings
only when it has no error and no warning.

| Case | What the message says |
|---|---|
| YAML that does not parse, a key twice, a tab, two documents, an unknown tag | the position and what is wrong, in our words |
| `${X}` inside `[ ]` or `{ }` without quotes | put quotes around `${...}` there |
| a value that starts with `*` (an alias to nothing) | a glob that starts with `*` needs quotes: `'**/login'` |
| a setting or block with nothing after the colon | it has no value: give it one, or remove the line |
| a number where text is needed (`version: 1.4`) | put it in quotes |
| an empty file, a list, a plain text | the config must be settings (`key: value`); accepted keys |
| a missing variable | the setting, the variable, and the `${NAME:-text}` form |
| a leftover `smokejumper.config.{ts,mts,mjs,js}` and no YAML beside it, or `--config` naming one | configs are YAML since 0.4.0; run `smokejumper init` and copy your settings into the new file |

A leftover file stops every command that reads a config, also one that works with none (`crawl`), because its settings would be
lost unseen. `init` is the exception: it writes the YAML file and warns that the old one is no longer read. A leftover beside a
YAML file is ignored. The walk above the working directory treats a leftover like a config: it stops there with the same error.
A leftover is never opened and never run. Anchors are bounded by the parser's own alias limit.

## `init`

- Always writes `smokejumper.config.yaml`, whatever `package.json` says. The sign-in script keeps its rule (`.ts` in a
  `"type": "module"` package, else `.mts`).
- The same content as now, made from `CONFIG_REFERENCE`: three settings on, each other setting once, commented out at its
  default with its explanation, one block for each section, examples marked `Example`. A test uncomments every line and gets the
  defaults from the loader.
- One comment mark (`# `) in front of each line, so that removing it gives valid YAML with the right indentation.

## Editor help

`packages/cli/config.schema.json` ships in the package: a JSON Schema made from the loader's own schema and the explanations of
`CONFIG_REFERENCE`, by a script, with a test that fails when the file is out of date. The first line of the file `init` writes names
its public address, `https://unpkg.com/smokejumper/config.schema.json`, which works from the publish of 0.4.0 on and always gives
the newest version. A path into `node_modules` would be missing for everyone who runs `npx`. Only an editor ever fetches it;
smokejumper does not. The file is in the package's `files`.

## What goes away

`defineConfig` and the type `SmokejumperConfig` as exports of the package, the `import()` of a config, the hint for a missing
package, the choice between `.ts` and `.mts` for the config.

## Order of work

1. YAML loads beside the code configs; `init`, the schema file and a shared test helper that writes a config.
2. In parallel: the tests and fixtures, the docs, the skill and the site.
3. The code configs are removed and the leftover error comes in. Every merge is green.
4. A security review of its own, then the full checks, `eval` and the pictures.

## Checks

- Unit tests for each row of the error table, each form of `${...}`, the lookup, `init`, and the schema file.
- A test that a config holding code or a tag runs nothing.
- Masking (D421, D424, D427) works for secrets that come from `${...}`: headers, password, `baseURL`.
- `eval` scores the same with the fixtures' configs as YAML. One line of `scripts/eval.ts` changes (the temporary config it writes);
  the owner allowed that line on 2026-12-21.
- Docs, skill, action texts, site pages, the pictures that show the config, and the film's config shot follow.
