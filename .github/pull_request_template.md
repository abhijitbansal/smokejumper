## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## How it was checked

<!-- The commands you ran and what they printed. CONTRIBUTING.md lists them. -->

- [ ] `npx -y pnpm@12.23.0 typecheck`
- [ ] `npx -y pnpm@12.23.0 test`
- [ ] `npx -y pnpm@12.23.0 eval` (for a change to a check, the runner or a fixture)

## Checklist

- [ ] A failing test came first, and I saw it fail.
- [ ] A user-visible change has a file in `.changeset/` and its docs in the same pull request.
- [ ] A new judgment call has an entry in `docs/DECISIONS.md`; a new dependency has one before it is added.
- [ ] A report schema change has a migration note in `docs/report-schema.md`.
- [ ] No planted-trap expectation was weakened.
