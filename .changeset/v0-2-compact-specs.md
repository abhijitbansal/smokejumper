---
'smokejumper': minor
---

- Specs can live in one YAML file: `<specsDir>/*.yaml` (or `.yml`) maps each spec id to `route`, `purpose`, `checks` and the other keys a `.md` spec takes, plus an optional `notes`. `.md` specs keep working, side by side.
- `run --changed` selects only the entries of a YAML file that changed, not every entry in it.
- `plan` writes drafts into `specs.yaml` by default (a draft with flows stays a `.md` file); `--format md|yaml` picks one form for every draft. Comments and order in `specs.yaml` are kept.
- `plan --pack` takes several routes, a dynamic one as `<route>=<path>`, or `--routes-file <file>`. Routes that already have a spec are skipped.
- `smokejumper routes [--json] [--crawl]` lists every route the adapter, a crawl and the specs know, and which spec covers each.
- The skill gains a bootstrap-specs reference: list the routes, pack the ones without a spec, draft them with the agent's own model, ingest.
- Upgrade note: every `.yaml` and `.yml` file in `specsDir` is now read as specs. Move any other YAML file out of that folder.
